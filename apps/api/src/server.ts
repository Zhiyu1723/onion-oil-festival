import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { ApiError } from "./api-error.js";
import path from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest
} from "fastify";
import {
  createAdminAuthService,
  readAdminToken,
  type AdminAuthService
} from "./admin-auth.js";
import {
  createAiService,
  type AiRecommendation,
  type AiService
} from "./ai.js";
import {
  createAuthService,
  isValidLegacyUserId,
  type AuthService,
  type LoginIdentity
} from "./auth.js";
import {
  backfillItemCoordinates,
  openDatabase,
  readDatabaseConfig,
  seedDemoData,
  type AppDatabase
} from "./db.js";
import {
  CoordinateError,
  coordinateSourceOf,
  parseCoordinates,
  type CoordinateSource,
  type Coordinates
} from "./coordinates.js";
import { nearbyItems } from "./geo.js";
import {
  resolveLandmark,
  resolveLocationInput,
  type CampusLandmark
} from "./landmarks.js";
import {
  createLandmarkStore,
  seedLandmarks,
  type LandmarkStore
} from "./landmark-store.js";
import {
  createImageStorage,
  type ImageStorage
} from "./storage.js";
import {
  rankFuzzySearch,
  rankPossibleMatches,
  type MatchableItem
} from "./matching.js";
import {
  createNfcSchemeService,
  findAssetForPublish,
  registerNfcRoutes,
  type NfcSchemeService
} from "./nfc.js";

const CATEGORIES = new Set([
  "证件卡包",
  "电子设备",
  "钥匙",
  "书籍资料",
  "衣物",
  "运动用品",
  "其他"
]);

/** 管理后台走独立的 `ADMIN_TOKEN`，不受登录门禁约束。 */
const ADMIN_PREFIX = "/api/admin/";

/**
 * 后台新建条目时挂的归属值。
 *
 * `items.owner_user_id` 是 `NOT NULL` 但**没有外键**（只有 `item_images`
 * 有外键指向 `items`），所以这里可以放一个固定标识，不必先建一个用户。
 *
 * 用一个显眼的、不可能是真实 openid 的值：后台造的数据不该被误当成
 * 某个真实用户的发布（公开列表里的 `isOwner` 判断依赖它）。
 */
const ADMIN_ITEM_OWNER_ID = "admin-console";

/** 认证相关的接口本身必须放行，否则永远登不进去。 */
const LOGIN_EXEMPT_PREFIXES = ["/api/auth/", "/api/health"] as const;

/**
 * 是否是 API 请求。
 *
 * 只有 API 才受门禁约束；静态页面与上传的图片要能匿名加载，
 * 否则「请先登录」这个提示本身都渲染不出来。
 */
function isApiRequest(url: string): boolean {
  return url.startsWith("/api/");
}

/**
 * 导出是为了让测试能直接注入 `adminAuth`，
 * 而不必依赖 `process.env`（多测试并行时会互相干扰）。
 */
export interface BuildServerOptions {
  /**
   * 已打开的数据库实例。传入时不再自行创建连接池。
   *
   * 这里收的是实例而不是路径：MySQL 连接池必须异步创建，
   * 无法放进同步的选项对象。测试通过它注入连到测试库的实例。
   */
  database?: AppDatabase;
  uploadsDir?: string;
  webDistDir?: string;
  seed?: boolean;
  logger?: boolean;
  ai?: AiService;
  auth?: AuthService;
  adminAuth?: AdminAuthService;
  /** 是否要求访客必须先建立微信会话。缺省读 LOGIN_REQUIRED。 */
  loginRequired?: boolean;
  /** 图片存储后端。缺省按环境变量在本地磁盘与对象存储之间选择。 */
  imageStorage?: ImageStorage;
  /** NFC Scheme 服务。测试可注入假实现，避免访问微信开放接口。 */
  nfcSchemes?: NfcSchemeService;
  /**
   * 校园地点字典（管理员可在后台编辑）。
   * 测试可注入内存实现，避免为「改一个坐标」起一个数据库。
   */
  landmarkStore?: LandmarkStore;
}

interface ItemInput {
  type?: unknown;
  title?: unknown;
  category?: unknown;
  location?: unknown;
  occurredAt?: unknown;
  description?: unknown;
  contactOwner?: unknown;
  imageUrls?: unknown;
  /** 可选坐标（gcj02）。缺省表示用户没有给出位置。 */
  latitude?: unknown;
  longitude?: unknown;
  /** NFC 碰一碰发布时携带的标签凭证；普通发布为空。 */
  nfcToken?: unknown;
}

interface ClaimInput {
  description?: unknown;
  contact?: unknown;
}

interface UploadInput {
  dataUrl?: unknown;
}

/**
 * 从数据库读出的条目行。
 *
 * `isOwner` 是 SQL 里的 `CASE WHEN ... THEN 1 ELSE 0 END`，
 * 因此是 **number**（SQLite/MySQL 都不返回布尔）。
 */
interface PublicItemRow {
  id: string;
  type: "lost" | "found";
  title: string;
  category: string;
  location: string;
  occurredAt: string;
  description: string;
  status: "open" | "contacted" | "closed";
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  /**
   * 可选坐标（gcj02）。数据库列可空，所以这里必须允许 null ——
   * 不能写成 `number`，否则类型系统会掩盖「大量历史条目没有坐标」这个事实，
   * 而空间逻辑正是靠区分「有 / 没有」来决定是否降级。
   */
  latitude: number | null;
  longitude: number | null;
  /**
   * 坐标来源的**原始**数据库值。
   *
   * 刻意叫 `...Raw`：库里是 VARCHAR，可能存着任何历史遗留值
   * （拼错的、大小写不一致的、迁移时塞进去的）。类型标成
   * `CoordinateSource` 会谎称「这个值已经合法了」，
   * 于是脏数据会被当成可信来源直接透给界面。
   *
   * 归一化只在 `publicItem` 里做一次，出口只有一个。
   */
  coordinateSourceRaw: string | null;
  coverImage: string | null;
  claimCount: number;
  isOwner: number;
}

/**
 * 对外返回的详情。与行类型的差异：
 *   - `isOwner` 已转成真正的布尔，客户端不必再判 0/1；
 *   - `coordinateSourceRaw` 已被归一成 `coordinateSource`，原始值不透出；
 *   - 多出 `ownerContact`（仅发布者/管理页可见）与 `images` 图片列表。
 */
type ItemDetail = Omit<
  PublicItemRow,
  "isOwner" | "claimCount" | "coordinateSourceRaw"
> & {
  claimCount: number;
  isOwner: boolean;
  /** 归一后的坐标来源；`none` 表示没有坐标。 */
  coordinateSource: CoordinateSource;
  ownerContact: string | null;
  images: string[];
};

interface AiResponseMetadata {
  configured: boolean;
  requested: boolean;
  used: boolean;
  model: string | null;
  message: string | null;
}

// ApiError 独立成模块，NFC 路由与主服务共用同一套错误响应。
/**
 * 转义一个 CSV 字段。
 *
 * 逗号、双引号、换行都必须用双引号包起来，内部的双引号要翻倍——
 * 用户的描述里这些字符都很常见，不转义会把表格结构冲乱。
 * 另外以 `=`、`+`、`-`、`@` 开头的值会被 Excel 当成公式执行，
 * 前面加一个单引号阻断（CSV 注入）。
 */
function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  const guarded = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  if (/[",\r\n]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

  function requireText(
    value: unknown,
    label: string,
    minLength: number,
    maxLength?: number
  ): string {
    if (typeof value !== "string") {
      throw new ApiError(400, `请填写${label}`);
    }

    const trimmed = value.trim();
    const belowMin = trimmed.length < minLength;
    const aboveMax =
      typeof maxLength === "number" && trimmed.length > maxLength;
    if (belowMin || aboveMax) {
      /*
       * maxLength 省略 = 不设上限（发布信息的自由文本）。
       * 这时不能再说「需为 X–Y 个字符」—— 那会把「请填写」说成了一句谎言：
       * 用户填了 1 个字而字段 1 个字都不接受时，提示里得说清是必填，不是长度不够。
       */
      if (typeof maxLength !== "number") {
        throw new ApiError(
          400,
          minLength <= 1 ? `请填写${label}` : `${label}至少需 ${minLength} 个字符`
        );
      }
      throw new ApiError(
        400,
        `${label}需为 ${minLength}–${maxLength} 个字符`
      );
  }
  return trimmed;
}

  /**
   * 发布信息时三个选填字段的缺省值。
   *
   * 地点留空时记为「未填写地点」（也不会参与字典坐标匹配）；公开特征留空时
   * 显示一句占位说明；联系方式留空时记为「未填写联系方式」。放在服务端统一
   * 兜底：用户发布、编辑与后台新建、编辑四条路径都走这里，不依赖客户端是否
   * 记得带字段，也不允许把空字符串原样写进库。
   */
  const DEFAULT_ITEM_LOCATION = "未填写地点";
  const DEFAULT_ITEM_DESCRIPTION = "发布者未填写物品特征说明。";
  const DEFAULT_ITEM_CONTACT = "未填写联系方式";

  /** 读取选填文本：缺省或只有空白时使用 fallback。 */
  function optionalText(value: unknown, fallback: string): string {
    if (typeof value !== "string") {
      return fallback;
    }
    const trimmed = value.trim();
    return trimmed || fallback;
  }

/**
 * 从地点名推导主键。
 *
 * 中文名只保留其中的拉丁字母与数字（拼音、英文缩写之类），
 * 中文本身被丢掉 —— 因为「清华大学第六教学楼」直接进 id 会是
 * 一长串百分号编码，在 URL 里既难看又容易出错。
 *
 * 推不出任何字符时返回空串，由调用方给出可读的错误提示，
 * 而不是在这里抛 —— 这里只负责「能不能算出一个 id」。
 */
function landmarkIdFromName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug;
}

/**
 * 校验管理端提交的地点表单。
 *
 * 坐标复用 `parseCoordinatesOrFail` 而不是另写一套：那一套已经踩过
 * 「数组会被 Number 悄悄转成单元素」「(0,0) 是定位失败」这些坑，
 * 而且带校园包围盒校验 —— 管理员手填一个越界坐标，和第 5 条那样
 * 让条目在地图上跑到校外去，是同一个错误。
 */
function parseLandmarkInput(body: unknown): {
  name: string;
  aliases: string[];
  latitude: number;
  longitude: number;
  zone: string;
} {
  const raw = (body ?? {}) as Record<string, unknown>;

  const name = requireText(raw.name, "地点名", 2, 128);
  const zone = requireText(raw.zone, "所属区域", 2, 64);

  /*
   * 别名是可选的。允许空数组 —— 很多地点只有一个叫法，
   * 强迫管理员编一个别名只会让他填垃圾数据。
   */
  const aliases: string[] = [];
  if (raw.aliases !== undefined && raw.aliases !== null) {
    if (!Array.isArray(raw.aliases)) {
      throw new ApiError(400, "别名需要是一个列表");
    }
    if (raw.aliases.length > 20) {
      throw new ApiError(400, "别名最多 20 个");
    }
    for (const item of raw.aliases) {
      if (typeof item !== "string") {
        throw new ApiError(400, "别名需要是文本");
      }
      const alias = item.trim();
      if (!alias) continue;
      if (alias.length > 64) {
        throw new ApiError(400, "单个别名最多 64 个字符");
      }
      // 去重：同一个别名填两遍没有意义，还会让匹配打分重复计权。
      if (!aliases.includes(alias)) aliases.push(alias);
    }
  }

  const coordinates = parseCoordinatesOrFail(raw.latitude, raw.longitude);
  if (!coordinates) {
    throw new ApiError(400, "请填写这个地点的坐标");
  }

  return {
    name,
    aliases,
    latitude: coordinates.latitude,
    longitude: coordinates.longitude,
    zone
  };
}

function parseIsoDate(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ApiError(400, "请填写遗失或拾获时间");
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ApiError(400, "遗失或拾获时间格式不正确");
  }
  return date.toISOString();
}

/** 解析并校验物品类型。 */
function parseItemType(value: unknown): "lost" | "found" {
  if (value === "lost" || value === "found") {
    return value;
  }
  throw new ApiError(400, "请选择寻物或招领");
}

/** 校验物品类别必须在支持列表内。 */
function parseCategory(value: unknown): string {
  const category = requireText(value, "物品类别", 2, 20);
  if (!CATEGORIES.has(category)) {
    throw new ApiError(400, "请选择支持的物品类别");
  }
  return category;
}

/**
 * 坐标校验的适配层。
 *
 * `coordinates.ts` 里的 `CoordinateError` 继承 `Error` 而不是 `ApiError`，
 * 因为那个模块刻意不知道 HTTP 的存在（纯函数、可独立测试）。
 * HTTP 状态码在这里补上：校验失败一律是 400。
 *
 * 显式写出「这两个字段来自请求体」，避免把别的对象误传进来。
 */
function parseCoordinatesOrFail(
  latitude: unknown,
  longitude: unknown
): Coordinates | null {
  try {
    return parseCoordinates(latitude, longitude);
  } catch (error) {
    if (error instanceof CoordinateError) {
      throw new ApiError(400, error.message);
    }
    throw error;
  }
}

/**
 * 「附近」查询的默认半径（米）。
 *
 * 取 1000 米而不是更小：清华园东西向约 1.5 公里、南北向约 1.2 公里，
 * 1 公里足以覆盖「同一个教学区」，又不至于把整个校园都算进来。
 * 更小（如 200 米）会让字典坐标的估算误差（可达百米级）把结果误筛掉。
 */
const NEARBY_DEFAULT_RADIUS_METERS = 1000;

/*
 * `resolveLocationInput`（把地点文本解析成坐标）已搬到 `landmarks.ts`。
 *
 * 搬家的原因：灌演示数据、回填老数据也都要用它，而那些逻辑在 `db.ts` 里，
 * 从 `server.ts` 导入会形成循环依赖（server → db → server）。
 * 这个包装本身没什么逻辑（`resolveLandmark` + 固定 `source: "dictionary"`），
 * 放在字典旁边反而更贴近它的语义。
 */

/**
 * 新建物品时该落库的坐标来源。
 *
 * 存在的意义是**如实记录**，而不是事后推断：坐标一旦存成一对数字，
 * 「谁给的」这个信息就没了。所以在这里当场记下来。
 *
 * 返回 `null` 表示「没有坐标，也就没有来源可记」。用 NULL 而不是
 * `"none"`：这一列只在有坐标时才有意义，硬塞字符串容易在读取时误判。
 *
 * ## 参数只收 `submitted`
 *
 * 调用方应当传**用户提交的**坐标，而不是最终落库的坐标：最终坐标可能
 * 是服务端自己按地名估的，那不算「用户选的点」。之前这里收的是合并后的
 * 坐标，于是后台新建一条只有地名的信息会被记成 `user`（实心图钉 =
 * 精确位置），而它其实是估算的。
 *
 * @param submitted 用户/管理员**提交**的坐标（已校验），没提交则为 null
 * @param resolvedFromText 服务端从地点文字解析出的结果（字典估算）
 */
function coordinateSourceForCreate(
  submitted: Coordinates | null,
  resolvedFromText: { source: CoordinateSource } | null
): CoordinateSource | null {
  if (submitted) return "user";
  return resolvedFromText ? resolvedFromText.source : null;
}

/**
 * 编辑物品时该落库的坐标来源。
 *
 * ## 为什么在 JavaScript 里算，而不是写进 UPDATE 的 SET 子句
 *
 * MySQL 的 `UPDATE ... SET` 是**从左到右求值**的，引用列名时拿到的是
 * **已经被前面赋值过的新值**。所以下面这种写法看着对、实际恒真：
 *
 * ```sql
 * SET latitude = ?, longitude = ?,
 *     coordinate_source = CASE
 *       WHEN latitude <=> ? AND longitude <=> ? THEN coordinate_source
 *       ELSE 'user' END
 * ```
 *
 * 到 CASE 执行时 `latitude` 已经是新值了，等于在比较「新值 <=> 新值」，
 * 于是永远走 THEN 分支 —— 「重新选点」永远更新不了来源，
 * 界面就一直把一个用户亲手选的点当成估算值。SQL 毫无语法问题，
 * 报错也不会有，属于最难发现的一类 bug。
 *
 * 所以这里用「先读旧值、再在 JS 里比」的方式，绕开 SET 的求值顺序。
 *
 * ## 判据
 *
 * 坐标没变 → 保留原来源。
 * 编辑页会把条目原有坐标回填进表单再原样提交，那种提交不该把
 * 字典估算（dictionary）洗成用户选点（user）—— 改个错别字的操作
 * 不该改变位置的精确度声明。
 *
 * 判据用「坐标是否相同」而不是让客户端声明来源：客户端上报来源
 * 等于可以伪造，而「这两对数是否一致」是服务端自己能验证的事实。
 *
 * 坐标被清空时来源也清空，避免留下「有来源、没坐标」的悬空状态。
 */
function resolveEditedCoordinateSource(
  previous: {
    latitude: number | null;
    longitude: number | null;
    source: string | null;
  } | null,
  next: Coordinates | null,
  resolvedFromText: Coordinates | null
): CoordinateSource | null {
  if (!next) return null;
  if (!previous) {
    return sameCoordinates(next, resolvedFromText) ? "dictionary" : "user";
  }

  const unchanged =
    previous.latitude !== null &&
    previous.longitude !== null &&
    Number(previous.latitude) === next.latitude &&
    Number(previous.longitude) === next.longitude;

  if (!unchanged) {
    /*
     * 坐标变了，但可能是**服务端自己**从地点文字匹配出来的。
     *
     * 之前这里一律返回 user（「坐标变了就是重新选点」）。对用户在编辑页
     * 重新选点确实如此，但对后台编辑是错的：管理员清掉坐标后，服务端会拿
     * 地点文字去字典里查一个，那是估算、不是有人亲手选的点。记成 user 会
     * 把这条画成「实心图钉 = 精确位置」，等于替发布者断言了一件我们并不
     * 知道的事 —— 而用户会照着这个点去找东西。
     *
     * 判据是与字典匹配结果**完全相同**：真正的选点是任意精度的小数，
     * 不可能恰好等于字典里那两位小数的值。
     */
    return sameCoordinates(next, resolvedFromText) ? "dictionary" : "user";
  }

  // 坐标没变：保留原来源。原来源为空（老数据）时只能是 unknown，
  // 不能因为「这次提交带了坐标」就升格成 user。
  if (previous.source === "user" || previous.source === "dictionary") {
    return previous.source;
  }
  return "unknown";
}

/** 两组坐标是否完全相同。任一方为空都算不相同。 */
function sameCoordinates(
  a: Coordinates | null,
  b: Coordinates | null
): boolean {
  if (!a || !b) return false;
  return a.latitude === b.latitude && a.longitude === b.longitude;
}

/**
 * 最终落库的坐标：优先用提交的，没有就拿地点文字去字典里查一个。
 *
 * 抽成一个函数是因为**三条路径共用这条规则**（用户发布、后台新建、
 * 后台编辑）。分开写必然有一条会漏掉自动匹配 —— 线上正是这样出的故障：
 * 在后台改一条信息，坐标就被清成 NULL，条目在地图上直接消失。
 *
 * 同时返回 `fromText`（字典解析的**完整结果**，含 `source`），
 * 让调用方能据此把来源记成 dictionary 而不是 user：
 * 估算出来的点不该冒充发布者亲手选的点。
 *
 * `landmarks` 是**管理员维护的那份字典**（从 `landmarks` 表读来）。
 * 显式传进来而不是让这个函数自己去读：它是热点路径（每次发布/编辑都会走），
 * 而 store 里有进程内缓存，重复读取不会带来数据库往返。
 */
function resolveItemCoordinates(
  submitted: Coordinates | null,
  location: string,
  landmarks: CampusLandmark[]
): {
  coordinates: Coordinates | null;
  fromText: { coordinates: Coordinates; source: CoordinateSource; landmarkName: string } | null;
} {
  if (submitted) {
    return { coordinates: submitted, fromText: null };
  }
  const fromText = resolveLocationInput(location, landmarks);
  return { coordinates: fromText?.coordinates ?? null, fromText };
}

/**
 * 云托管对象存储的文件 ID，形如：
 *
 *   cloud://<环境ID>.<存储桶ID>/<路径>
 *
 * 例：`cloud://prod-1a2b3c.6537-prod-1a2b3c-1300000000/items/2026-12-03/a1b2.jpg`
 */
const CLOUD_FILE_ID_PATTERN =
  /^cloud:\/\/([a-z0-9][a-z0-9-]*)\.([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9][A-Za-z0-9._/-]*\.(?:jpg|jpeg|png|webp))$/i;

/** 本地磁盘上的图片路径，局域网调试模式下的形式。 */
const LOCAL_UPLOAD_PATTERN = /^\/uploads\/([a-f0-9-]+\.(?:jpg|png|webp))$/;

/**
 * 校验图片地址，通过时原样返回（地址就是要存进库里的值）。
 *
 * 接受两种形式，分别对应两条上传路径：
 *
 * 1. `cloud://...` —— 小程序直传对象存储得到的文件 ID（云托管模式）。
 *    只校验形状与**环境 ID 前缀**：前缀不对说明这个文件不属于本环境，
 *    存进去之后小程序也读不出来。文件是否真实存在无从查证（要调对象存储
 *    接口），所以这里不做存在性校验。
 * 2. `/uploads/<uuid>.<ext>` —— 局域网调试模式下后端存到本地磁盘的路径。
 *    文件必须真实存在，因此上传目录之外的路径无法被引用。
 */
function validateImageUrl(rawUrl: unknown, uploadsDir: string): string {
  if (typeof rawUrl !== "string") {
    throw new ApiError(400, "图片地址格式不正确");
  }

  const cloudMatch = rawUrl.match(CLOUD_FILE_ID_PATTERN);
  if (cloudMatch) {
    const environmentId = cloudMatch[1];
    const expected = readCloudEnvironmentId();
    if (expected && environmentId !== expected) {
      throw new ApiError(400, "图片地址无效，请重新上传");
    }
    return rawUrl;
  }

  const localMatch = rawUrl.match(LOCAL_UPLOAD_PATTERN);
  if (localMatch?.[1] && existsSync(path.join(uploadsDir, localMatch[1]))) {
    return rawUrl;
  }

  throw new ApiError(400, "图片地址无效，请重新上传");
}

/**
 * 当前云托管环境 ID。
 *
 * 云托管会注入 `CBR_ENV_ID`（见官方「容器内变量信息」文档），所以不需要再手工
 * 配置一份；没有这个变量说明不在云托管里跑（局域网调试），此时返回 null，
 * 图片校验就跳过环境前缀比对。
 */
function readCloudEnvironmentId(): string | null {
  const value = process.env.CBR_ENV_ID?.trim();
  return value ? value : null;
}

/** 解析并校验图片地址列表，最多 3 张。 */
function parseImageUrls(value: unknown, uploadsDir: string): string[] {
  const requested = Array.isArray(value) ? value : [];
  if (requested.length > 3) {
    throw new ApiError(400, "最多上传 3 张图片");
  }
  return requested.map((rawUrl) => validateImageUrl(rawUrl, uploadsDir));
}

/**
 * 清理不再被引用的图片文件。
 *
 * 只处理本地磁盘上的图片（局域网调试模式）。云托管对象存储上的文件**不在这里
 * 删除**：删对象存储文件要走 COS SDK 或开放接口服务，属于另一条链路；而且对象
 * 存储里留下孤儿文件只是占用少量空间，不会让用户看到坏图，因此优先保证不影响
 * 编辑/删除本身。真正要清理时在控制台按前缀批量删即可。
 *
 * 调用方需自行确认这些图片已经没有任何条目引用。
 */
function removeUnreferencedLocalImages(
  images: Array<{ url: string }>,
  uploadsDir: string
): void {
  for (const image of images) {
    const fileName = image.url.replace(/^\/uploads\//, "");
    // 不是本地图片（云文件 ID、外链）时跳过：否则会去删一个同名的本地文件。
    if (fileName === image.url) {
      continue;
    }
    try {
      rmSync(path.join(uploadsDir, fileName), { force: true });
    } catch {
      // 清理失败不影响编辑/删除结果，最多留下一个孤儿文件。
    }
  }
}

interface OwnedItemRow {
  id: string;
  ownerUserId: string;
  status: "open" | "contacted" | "closed";
  title: string;
}

/**
 * 载入物品并确认当前用户是发布者。
 * 「不存在」返回 404，「不是我的」返回 403，避免用 403 泄漏 id 是否存在。
 */
async function requireOwnedItem(
  database: AppDatabase,
  itemId: string,
  userId: string
): Promise<OwnedItemRow> {
  const item = (await database
    .prepare(
      "SELECT id, owner_user_id AS ownerUserId, status, title FROM items WHERE id = ?"
    )
    .get(itemId)) as OwnedItemRow | undefined;

  if (!item) {
    throw new ApiError(404, "没有找到这条信息", "NOT_FOUND");
  }
  if (item.ownerUserId !== userId) {
    throw new ApiError(403, "只有发布者可以修改这条信息", "FORBIDDEN");
  }
  return item;
}

/**
 * 读取调用方来自微信生态的 openid；不是来自微信生态时返回 null。
 *
 * 微信云托管会在 `wx.cloud.callContainer` 的请求上注入这些头：
 *
 * - `X-WX-SOURCE` —— 调用来源。官方文档明确说明：
 *   **「请求处理时如需保证调用来源是微信生态端，请判断 X-WX-SOURCE 头部是否存在」**，
 *   所以「这个头存在」就是官方的可信校验方式，不需要再比对具体取值。
 *   必须做这个校验：光看 `X-WX-OPENID` 的话，任何能直接访问服务的请求
 *   都能自己伪造一个 openid 冒充别人。
 * - `X-WX-FROM-OPENID` —— 资源复用场景下（环境共享给别的小程序）的用户
 *   OpenID。此时 `X-WX-OPENID` **不存在**，所以要先看这个。
 * - `X-WX-OPENID` —— 本环境所属小程序的用户 OpenID。
 *
 * 头名大小写不敏感，Node 会把它们统一转成小写，因此这里用小写键读取。
 */
function readWechatOpenId(request: FastifyRequest): string | null {
  const source = request.headers["x-wx-source"];
  if (typeof source !== "string" || !source.trim()) {
    return null;
  }

  for (const name of ["x-wx-from-openid", "x-wx-openid"]) {
    const value = request.headers[name];
    const openid = Array.isArray(value) ? value[0] : value;
    if (typeof openid === "string" && openid.trim()) {
      return openid.trim();
    }
  }
  return null;
}

/**
 * 从请求中解析当前用户身份，优先级：
 *
 * 1. `Authorization: Bearer <token>` —— 由 `POST /api/auth/login` 签发的会话
 * 2. 微信云托管的 `X-WX-OPENID` —— 云托管直接注入 openid，不需要换 code
 * 3. `x-user-id` —— 小程序未接入登录前的临时设备身份，保留向后兼容
 *
 * 三种方式解析出的都是同一个用户 ID，数据库结构不变。
 */
function resolveUserId(
  request: FastifyRequest,
  auth: AuthService,
  required: true
): Promise<string>;
function resolveUserId(
  request: FastifyRequest,
  auth: AuthService,
  required?: false
): Promise<string | null>;
async function resolveUserId(
  request: FastifyRequest,
  auth: AuthService,
  required = false
): Promise<string | null> {
  const authorization = request.headers.authorization;
  if (typeof authorization === "string" && authorization.startsWith("Bearer ")) {
    const token = authorization.slice("Bearer ".length).trim();
    if (!token) {
      throw new ApiError(401, "登录状态无效，请重新进入小程序", "UNAUTHORIZED");
    }
    const userId = await auth.resolveToken(token);
    if (!userId) {
      throw new ApiError(401, "登录状态已过期，请重新进入小程序", "SESSION_EXPIRED");
    }
    return userId;
  }

  // 云托管注入的 openid：直接用，不经过 code2Session，也就不需要 AppSecret。
  const openid = readWechatOpenId(request);
  if (openid) {
    return await auth.identify(openid, readAnonymousId(request));
  }

  const userId = readAnonymousId(request);
  if (!userId) {
    if (required) {
      throw new ApiError(401, "请先建立临时身份", "UNAUTHORIZED");
    }
    return null;
  }
  return userId;
}

/**
 * 读取设备临时身份（`x-user-id`）。
 *
 * 客户端可以随便填这个头，所以它**只用于归属数据与兼容旧数据，绝不用于鉴权**
 * （见 `hasVisitorSession`）。格式不合法时按「没有」处理，而不是报错：
 * 它只是兜底身份，不该因为这个头写错就把请求打回去。
 */
function readAnonymousId(request: FastifyRequest): string | null {
  const header = request.headers["x-user-id"];
  const value = Array.isArray(header) ? header[0] : header;
  if (!value || !isValidLegacyUserId(value)) {
    return null;
  }
  return value;
}

/**
 * 访客是否已通过**可信身份**认证，用于门禁判定。
 *
 * 认两种身份：
 *
 * - `Authorization: Bearer <token>` —— 服务端签发的会话；
 * - 微信云托管的 openid 头 —— 云托管注入，调用方无法伪造（见 `readWechatOpenId`）。
 *
 * **不认 `x-user-id`**。这一点很关键：它是接入登录前的临时设备身份，
 * 客户端可以随便填。如果用它判门禁，任何人伪造一个头部就能读到全库数据，
 * 门禁完全等于没有。
 */
async function hasVisitorSession(
  request: FastifyRequest,
  auth: AuthService
): Promise<boolean> {
  const openid = readWechatOpenId(request);
  if (openid) {
    return true;
  }

  const authorization = request.headers.authorization;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
    return false;
  }
  const token = authorization.slice("Bearer ".length).trim();
  return Boolean(token) && (await auth.resolveToken(token)) !== null;
}

/**
 * 解析用于**归属**当前请求的用户 ID（不用于鉴权）。
 *
 * 有会话用会话身份；其次用云托管注入的 openid；
 * 都没有时回落到临时设备身份，仅供未启用门禁的本地调试与兼容旧数据使用。
 */
async function readVisitorUserId(
  request: FastifyRequest,
  auth: AuthService
): Promise<string | null> {
  const authorization = request.headers.authorization;
  if (typeof authorization === "string" && authorization.startsWith("Bearer ")) {
    const token = authorization.slice("Bearer ".length).trim();
    if (!token) {
      return null;
    }
    return await auth.resolveToken(token);
  }

  const openid = readWechatOpenId(request);
  if (openid) {
    return await auth.identify(openid, readAnonymousId(request));
  }

  return readAnonymousId(request);
}

function asBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

/**
 * 是否要求访客先登录。
 *
 * 默认**开启**：默认拒绝比默认放行安全——漏配只会让人进不来（立刻发现），
 * 漏关则会让人直接读到全库数据（不会发现）。
 * 只有在明确设置 0/false 时才关闭，用于本地调试。
 */
export function readLoginRequired(environment: NodeJS.ProcessEnv): boolean {
  const raw = environment.LOGIN_REQUIRED?.trim().toLowerCase();
  if (raw === undefined || raw === "") {
    return true;
  }
  return !["0", "false", "no", "off"].includes(raw);
}

/** 给状态接口用的一句话说明，便于前端直接展示原因。 */
export function describeLogin(
  required: boolean,
  wechatEnabled: boolean
): string {
  if (!required) {
    return "门禁当前已关闭（LOGIN_REQUIRED=0）：任何人都能直接读写数据";
  }
  if (!wechatEnabled) {
    return "已要求登录，但服务端缺少 WX_APPSECRET，当前是开发模式本地会话（不校验真实微信身份）";
  }
  return "需通过微信登录后使用；登录由 wx.login 静默完成";
}

/**
 * 把数据库行转成对外结构。
 *
 * 这里是坐标来源的**唯一出口**：`coordinateSourceRaw` 被归一成
 * `coordinateSource`（`user` / `dictionary` / `unknown` / `none`），
 * 原始值不再透出。
 *
 * 归一放在出口而不是各个 SELECT 里：读坐标的地方有六个查询，
 * 每个都判一次「这个字符串算不算合法来源」迟早会有一处写漏，
 * 漏掉的那处就会把脏数据当成可信来源交给界面。
 */
function publicItem(row: PublicItemRow) {
  const { coordinateSourceRaw, ...rest } = row;
  return {
    ...rest,
    coordinateSource: coordinateSourceOf({
      latitude: row.latitude,
      longitude: row.longitude,
      coordinateSource: coordinateSourceRaw as CoordinateSource | null
    }),
    claimCount: Number(row.claimCount),
    isOwner: asBoolean(row.isOwner)
  };
}

function aiCandidate(
  item: Pick<PublicItemRow, keyof MatchableItem>
): MatchableItem {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    category: item.category,
    location: item.location,
    occurredAt: item.occurredAt,
    description: item.description,
    // 坐标必须透传。否则空间排序永远拿不到参照点，「附近排前面」
    // 会静默失效 —— 不报错、只是不起作用，属于最难发现的一类 bug。
    latitude: item.latitude,
    longitude: item.longitude
  };
}

function createRateLimiter() {
  const buckets = new Map<string, number[]>();

  return (key: string, limit: number, windowMs: number) => {
    const now = Date.now();
    const recent = (buckets.get(key) ?? []).filter(
      (timestamp) => now - timestamp < windowMs
    );
    if (recent.length >= limit) {
      throw new ApiError(
        429,
        "操作过于频繁，请稍后再试",
        "RATE_LIMITED"
      );
    }
    recent.push(now);
    buckets.set(key, recent);
  };
}

function attachStaticRoutes(
  app: FastifyInstance,
  uploadsDir: string,
  webDistDir: string
): void {
  mkdirSync(uploadsDir, { recursive: true });

  void app.register(fastifyStatic, {
    root: uploadsDir,
    prefix: "/uploads/"
  });

  const indexFile = path.join(webDistDir, "index.html");
  const hasBuiltFrontend = existsSync(indexFile);

  if (hasBuiltFrontend) {
    void app.register(fastifyStatic, {
      root: webDistDir,
      prefix: "/",
      decorateReply: false,
      wildcard: false
    });
  }

  app.setNotFoundHandler((request, reply) => {
    const isClientRoute =
      request.method === "GET" &&
      !request.url.startsWith("/api") &&
      !request.url.startsWith("/uploads") &&
      (request.headers.accept ?? "").includes("text/html");

    if (isClientRoute && hasBuiltFrontend) {
      return reply
        .type("text/html; charset=utf-8")
        .send(readFileSync(indexFile));
    }

    return reply.code(404).send({
      error: {
        code: "NOT_FOUND",
        message: "没有找到该资源"
      }
    });
  });
}

async function itemDetail(
  database: AppDatabase,
  itemId: string,
  userId: string | null
): Promise<ItemDetail | undefined> {
  // 「是否为发布者」只决定联系方式是否可见：公开接口拿不到，发布者本人可以。
  // 管理页不是发布者，所以走 adminItemDetail，不能复用这里的过滤。
  return await readItemDetail(database, itemId, userId);
}

/**
 * 读出一条信息的完整字段。
 *
 * 联系方式单独查：只有 `ownerUserId` 与请求者一致（或调用方是管理页）时才回传。
 * 抽成独立函数是为了让 `itemDetail`（过滤）与 `adminItemDetail`（不过滤）
 * 共用同一段字段映射，避免两处 SQL 漂移。
 */
async function readItemDetail(
  database: AppDatabase,
  itemId: string,
  userId: string | null,
  revealOwnerContact = false
): Promise<ItemDetail | undefined> {
  const item = (await database
    .prepare(
      `
      SELECT
        i.id,
        i.type,
        i.title,
        i.category,
        i.location,
        i.occurred_at AS occurredAt,
        i.description,
        i.status,
        i.created_at AS createdAt,
        i.updated_at AS updatedAt,
        i.closed_at AS closedAt,
        i.latitude,
        i.longitude,
        i.coordinate_source AS coordinateSourceRaw,
        (
          SELECT url FROM item_images
          WHERE item_id = i.id
          ORDER BY sort_position ASC, id ASC
          LIMIT 1
        ) AS coverImage,
        (SELECT COUNT(*) FROM claims WHERE item_id = i.id) AS claimCount,
        CASE WHEN i.owner_user_id = ? THEN 1 ELSE 0 END AS isOwner
      FROM items i
      WHERE i.id = ?
      `
    )
    .get(userId ?? "", itemId)) as unknown as PublicItemRow | undefined;

  if (!item) {
    throw new ApiError(404, "没有找到这条信息", "NOT_FOUND");
  }

  const images = (await database
    .prepare(
      "SELECT url FROM item_images WHERE item_id = ? ORDER BY sort_position, id"
    )
    .all(itemId)) as Array<{ url: string }>;

  // 联系方式只在请求者本人是发布者时返回，公开访问拿不到。
  let ownerContact: string | null = null;
  if (revealOwnerContact || asBoolean(item.isOwner)) {
    const owner = (await database
      .prepare("SELECT contact_owner AS contactOwner FROM items WHERE id = ?")
      .get(itemId)) as { contactOwner: string } | undefined;
    ownerContact = owner?.contactOwner ?? null;
  }

  return {
    /*
     * 走 publicItem 而不是手工展开 `...item`。
     *
     * 手工展开会漏掉两件事：坐标来源没有被归一成 `coordinateSource`
     * （详情页就读不到，只能瞎猜措辞），而且原始的
     * `coordinateSourceRaw` 会**直接漏给客户端**。
     * 之前这里就是手工写的，所以列表有 coordinateSource、详情没有 ——
     * 同一份数据在两条读路径上不一致，而类型系统看不出这一点。
     */
    ...publicItem(item),
    ownerContact,
    images: images.map((image) => image.url)
  };
}

/**
 * 管理页视角的详情：**总是**返回发布者联系方式。
 *
 * 管理页的职责就是处理别人的条目，所以不能套用「仅发布者可见」的过滤——
 * 否则管理页看不到联系方式，也就无法联系失主。
 */
async function adminItemDetail(
  database: AppDatabase,
  itemId: string
): Promise<ItemDetail | undefined> {
  return await readItemDetail(database, itemId, null, true);
}

export async function buildServer(
  options: BuildServerOptions = {}
): Promise<FastifyInstance> {
  const uploadsDir =
    options.uploadsDir ?? path.resolve(process.cwd(), "uploads");
  const webDistDir =
    options.webDistDir ?? path.resolve(import.meta.dirname, "../../web/dist");
  const database =
    options.database ?? (await openDatabase(readDatabaseConfig(process.env)));
  const ai = options.ai ?? createAiService();
  const auth = options.auth ?? createAuthService(database);
  const adminAuth = options.adminAuth ?? createAdminAuthService();
  const loginRequired = options.loginRequired ?? readLoginRequired(process.env);
  const imageStorage =
    options.imageStorage ?? createImageStorage({ uploadsDir });
  const nfcSchemes = options.nfcSchemes ?? createNfcSchemeService();
  const landmarkStore = options.landmarkStore ?? createLandmarkStore(database);

  /*
   * 地点字典的播种放在这里，而不是 `openDatabase` 里。
   *
   * 理由只有一个：**必须在回填之前跑**。否则管理员补的地点还没进表，
   * 这一趟回填就用不上它，得等下次启动才生效 —— 症状是「我加了这个地点，
   * 可那条老数据地图上还是没位置」，看起来像没保存成功。
   *
   * 播种是幂等的（只补代码字典里缺的 id，不覆盖、不删除已存在的行），
   * 所以测试就算注入了自己的 store，这里照跑也无害：那只是一张
   * 交给我自己的测试库里的种子表，不会碰注入的实现。
   */
  const seededLandmarks = await seedLandmarks(database);
  const landmarkCount = (await landmarkStore.list()).length;

  // 门禁开启时默认不灌演示数据。
  //
  // 原因：seedDemoData 只在 items 为空时插入，所以「清空数据」之后
  // 一重启就会被重新灌满演示条目——用户以为清干净了，其实没有。
  // 需要演示数据时显式传 seed: true。
  const seedAllowed = options.seed ?? !loginRequired;
  if (seedAllowed) {
    await seedDemoData(database);
  }

  /*
   * 给「有地点文字、没有坐标」的老数据补上坐标。
   *
   * 自动匹配地点是后来才加上的，在此之前发布的条目坐标是 NULL —— 它们
   * 在地图上一条都不显示，而发布者明明写了清楚的地点。用户看到的就是
   * 「2 条信息里没有一条标了位置」。
   *
   * 只在启动时做一次，且只碰 NULL 的行：已有坐标（尤其是用户亲手选的
   * 精确点）绝不会被改写。
   *
   * ## 为什么**不**跟 `seedAllowed` 共用开关（踩过一次）
   *
   * 一开始把回填挂在了 `seedAllowed` 下面，理由是「测试传 `seed: false`
   * 时要拿到干净库」。但那个开关在**线上恰好是关的**：
   * 云托管设了 `LOGIN_REQUIRED=1`（登录门禁开着），而
   * `seedAllowed = seed ?? !loginRequired` —— 于是回填压根不会执行，
   * 这个修复在最需要它的那个环境里完全不起作用。
   *
   * 教训：一个开关只应控制一件事。灌演示数据和修老数据是两回事，
   * 前者按环境决定，后者是幂等的迁移、任何环境都该跑。
   * 测试若要「干净库」的确定状态，应当靠 `seed: false` 控制灌数据，
   * 而不是顺带把回填也关掉 —— 回填只碰 NULL 行，本来就不会干扰测试。
   */
  /*
   * 每次都从 store 读，而**不是**在启动时读一次存进变量。
   *
   * 一开始我确实写成了启动快照，那是个真 bug：管理员在后台改完坐标，
   * 那份快照还是旧的，得重启服务才生效 —— 症状正是「我明明改了，
   * 地图上还是老位置」。store 内部缓存整张表，所以这样写出不了数据库往返。
   */
  const backfilled = await backfillItemCoordinates(
    database,
    await landmarkStore.list()
  );
  await auth.purgeExpiredSessions();

  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 2 * 1024 * 1024
  });

  /*
   * 无条件打印回填结果，**成功也打印**。
   *
   * 原先只在「补了东西或还剩东西」时打印，于是最常见的情况
   * （没有缺坐标的行）反而静默 —— 部署之后无法从日志确认这一趟到底跑了没跑、
   * 有没有生效，只能去翻数据库。一次启动多一行日志的代价，
   * 换「出问题时能一眼看出是哪一种」：补了 N 条 / 没有可补的 / 还剩 N 条。
   *
   * 还剩的行会**把地点文字一起打出来**。线上第一次部署时日志只说
   * 「仍有 3 条未能匹配到地点」，看不出是哪 3 条、也不知道该往字典里补什么，
   * 只能去导 CSV 一条条对。地点文字是用户自己填的公开位置，
   * 不含姓名与联系方式，打进日志没有隐私问题。
   */
  const unmatchedNote =
    backfilled.unmatchedLocations.length > 0
      ? `；未匹配：${backfilled.unmatchedLocations.join("、")}`
      : "";
  app.log.info(
    `坐标回填：补上 ${backfilled.filled} 条，仍有 ${backfilled.remaining} 条未能匹配到地点${unmatchedNote}`
  );

  /*
   * 地点字典的播种结果，同样**成功也打印**。
   *
   * 理由与上面那条回填日志完全一样（见那段注释）。这里额外要说的一点是
   * 为什么「补上 0 条」也值得打：它区分了两种情况 ——
   *   - 字典已经同步好了（正常，0 条）；
   *   - 表是空的、代码默认值一条都没进去（异常）。
   * 只看「补上 0 条」分不出来，所以同一条日志里带上表里的总数：
   * 总数 0 就是异常，总数 66 才说明同步正常。
   */
  app.log.info(
    `地点字典：本次补上 ${seededLandmarks.inserted} 条默认地点，当前共 ${landmarkCount} 个`
  );

  /**
   * 容忍「声明了 application/json 但没有请求体」的请求。
   *
   * 微信小程序的 `wx.request` 会在没有请求体时**自动补上
   * `content-type: application/json` 并带 `content-length: 0`**
   * （已用回声服务器实测确认）。Fastify 默认的 JSON 解析器遇到空内容会抛
   * `FST_ERR_CTP_EMPTY_JSON_BODY`，把 DELETE 这类本来不需要请求体的
   * 请求判成 400——表现为「删除自己发布的信息失败」。
   *
   * 这里把「空内容」视为「没有请求体」，而**格式错误的 JSON 仍然照常报错**，
   * 不会因此放宽校验。
   *
   * 该行为无法用 app.inject 复现：注入请求不写 content-type 就不会触发这个
   * 解析分支，因此另有运行期检查专门守着（见 scripts/wechat-runtime-check.mjs）。
   */
  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (_request, body, done) => {
      const text = typeof body === "string" ? body.trim() : String(body);
      if (text.length === 0) {
        done(null, undefined);
        return;
      }
      try {
        done(null, JSON.parse(text));
      } catch (error) {
        const parseError = error as Error & { statusCode?: number };
        parseError.statusCode = 400;
        done(parseError);
      }
    }
  );

  const enforceRate = createRateLimiter();
  const aiMatchCache = new Map<
    string,
    { expiresAt: number; recommendations: AiRecommendation[] }
  >();

  app.addHook("onClose", async () => {
    await database.close();
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message
        }
      });
    }

    // 尊重 Fastify 自带的 4xx 判定，避免把「请求本身有问题」报成 500。
    // 例如 content-type 为 JSON 但请求体为空时会抛出 FST_ERR_CTP_EMPTY_JSON_BODY。
    // Fastify 5 的 error 形参类型是 unknown，这里显式窄化。
    const fastifyError = error as { statusCode?: number; code?: string };
    const statusCode =
      typeof fastifyError.statusCode === "number" ? fastifyError.statusCode : 500;
    if (statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({
        error: {
          code: fastifyError.code ?? "BAD_REQUEST",
          message: "请求内容不完整或格式不正确"
        }
      });
    }

    request.log.error(error);
    return reply.code(500).send({
      error: {
        code: "INTERNAL_ERROR",
        message: "服务器暂时没有完成这个操作"
      }
    });
  });

  app.get("/api/health", async () => ({
    ok: true,
    now: new Date().toISOString(),
    // 暴露用的是哪个图片存储后端，便于部署后一眼确认配置生效：
    // 线上若显示 local，说明图片会写进容器磁盘并在重建后丢失。
    storage: imageStorage.kind
  }));

  app.get("/api/ai/status", async () => ({
    configured: ai.enabled,
    model: ai.enabled ? ai.model : null,
    provider: "openai-responses"
  }));

  /**
   * 登录门禁：没有微信会话的请求一律拒绝。
   *
   * 判定是「默认拒绝」而不是「逐个列出要保护的接口」：
   * 将来新增一个接口时会自动受保护，不需要记得回来加鉴权——
   * 漏加一个就等于把整库数据暴露出去。
   */
  app.addHook("preHandler", async (request) => {
    if (!loginRequired) {
      return;
    }
    if (!isApiRequest(request.url)) {
      // 静态资源与上传的图片不设门禁：页面壳要先能加载出来，
      // 才轮得到前端去登录。图片本身也不是隐私数据（详情接口仍受保护）。
      return;
    }
    if (request.url.startsWith(ADMIN_PREFIX)) {
      // 管理后台走独立的 ADMIN_TOKEN。
      // 若也要求微信会话会死锁：管理员还没登录小程序，
      // 却连「请输入管理口令」这一步都看不到。
      return;
    }
    if (LOGIN_EXEMPT_PREFIXES.some((prefix) => request.url.startsWith(prefix))) {
      // 认证接口本身必须放行，否则永远登不进去。
      return;
    }
    if (await hasVisitorSession(request, auth)) {
      return;
    }
    throw new ApiError(
      401,
      "请先进入小程序完成微信登录",
      "LOGIN_REQUIRED"
    );
  });

  /**
   * 登录状态探测：小程序启动时先看服务端是否已配置真实微信登录、
   * 门禁是否开启、当前会话是否有效。
   */
  app.get("/api/auth/status", async (request) => {
    // 以实际生效的 auth 服务为准，而不是重新读一遍 process.env：
    // 两者不一致时（例如测试注入了自定义 auth），这里的回答必须反映真实行为。
    return {
      wechatLogin: auth.wechatEnabled,
      appIdSuffix: auth.appIdSuffix,
      mode: auth.wechatEnabled ? "wechat" : "development",
      message: auth.wechatEnabled
        ? "已配置微信登录，使用 code2Session 换取 openid"
        : auth.appIdSuffix
          ? "已读取 WX_APPID，但缺少 WX_APPSECRET，仍使用开发模式本地会话"
          : "未配置 WX_APPID / WX_APPSECRET，使用开发模式本地会话",
      login: {
        // 是否要求先登录才能使用平台。
        required: loginRequired,
        // 当前请求是否已带着有效会话（不把临时设备身份算作已登录）。
        authenticated: await hasVisitorSession(request, auth),
        message: describeLogin(loginRequired, auth.wechatEnabled)
      }
    };
  });

  /**
   * 用 `wx.login` 的 code 换取服务端会话。
   * `anonymousId` 是设备上已有的临时身份，用于把历史发布与申请迁移到新身份。
   */
  app.post("/api/auth/login", async (request) => {
    const body = (request.body ?? {}) as {
      code?: unknown;
      anonymousId?: unknown;
    };
    const code = typeof body.code === "string" ? body.code.trim() : "";
    const anonymousId =
      typeof body.anonymousId === "string" ? body.anonymousId.trim() : "";

    // 开发模式下没有 code 也要能用，因此只在真实微信登录时才强制要求 code。
    if (!code && auth.wechatEnabled) {
      throw new ApiError(400, "缺少微信登录 code");
    }

    enforceRate(`auth-login:${request.ip}`, 40, 10 * 60_000);

    let identity: LoginIdentity;
    try {
      identity = await auth.login(code, anonymousId || null);
    } catch (error) {
      // 微信 code2Session 调用失败（网络、超时、code 失效等）。
      // 原始原因只写日志，不回传给客户端，避免泄漏 appid 等细节；
      // 对用户而言这是「暂时登录不上」，因此用 502 而不是 500。
      request.log.error({ err: error }, "微信登录失败");
      throw new ApiError(
        502,
        "微信登录暂时没有完成，请稍后重试",
        "WECHAT_LOGIN_FAILED"
      );
    }

    return {
      token: identity.token,
      userId: identity.userId,
      expiresAt: identity.expiresAt,
      mode: identity.development ? "development" : "wechat"
    };
  });

  registerNfcRoutes(app, {
    database,
    schemes: nfcSchemes,
    resolveUser: (request) => resolveUserId(request, auth, true),
    parseCategory,
    validateImageUrl: (value) => validateImageUrl(value, uploadsDir),
    enforceRate
  });

  app.get("/api/items", async (request) => {
    const query = request.query as Record<string, string | undefined>;
    const userId = await resolveUserId(request, auth);
    const keyword = query.q?.trim() ?? "";
    const conditions: string[] = [];
    const params: Array<string | number> = [userId ?? ""];

    /**
     * 附近筛选的参照点。两种给法，优先级从高到低：
     *
     *   1. `lat`/`lng` 查询参数 —— 客户端拿到了真实定位，最准；
     *   2. `near` 查询参数（地点文本）—— 走地名模糊匹配，坐标是估算值。
     *
     * 显式坐标优先是刻意的：用户真的站在某个地方时，
     * 那个坐标比字典里手工估的值可信得多。
     *
     * `nearSource` 记录来源，让前端知道能不能说「就在你附近」。
     */
    let origin: Coordinates | null = null;
    let nearSource: CoordinateSource = "none";
    let nearLabel: string | null = null;

    const explicit = parseCoordinatesOrFail(query.lat, query.lng);
    if (explicit) {
      origin = explicit;
      nearSource = "user";
    } else {
      const fromText = resolveLocationInput(
        query.near,
        await landmarkStore.list()
      );
      if (fromText) {
        origin = fromText.coordinates;
        nearSource = fromText.source;
        nearLabel = fromText.landmarkName;
      }
    }

    if (query.includeClosed !== "1") {
      conditions.push("i.status <> 'closed'");
    }
    if (query.type === "lost" || query.type === "found") {
      conditions.push("i.type = ?");
      params.push(query.type);
    }
    if (query.category) {
      conditions.push("i.category = ?");
      params.push(query.category);
    }
    if (query.location?.trim()) {
      conditions.push("i.location LIKE ?");
      params.push(`%${query.location.trim()}%`);
    }
    if (query.from) {
      conditions.push("date(i.occurred_at) >= date(?)");
      params.push(query.from);
    }
    if (query.to) {
      conditions.push("date(i.occurred_at) <= date(?)");
      params.push(query.to);
    }

    const where = conditions.length
      ? `WHERE ${conditions.join(" AND ")}`
      : "";
    const rows = await database
      .prepare(
        `
        SELECT
          i.id,
          i.type,
          i.title,
          i.category,
          i.location,
          i.occurred_at AS occurredAt,
          i.description,
          i.status,
          i.created_at AS createdAt,
          i.updated_at AS updatedAt,
          i.closed_at AS closedAt,
          i.latitude,
          i.longitude,
          i.coordinate_source AS coordinateSourceRaw,
          (
            SELECT url FROM item_images
            WHERE item_id = i.id
            ORDER BY sort_position ASC, id ASC
            LIMIT 1
          ) AS coverImage,
          (SELECT COUNT(*) FROM claims WHERE item_id = i.id) AS claimCount,
          CASE WHEN i.owner_user_id = ? THEN 1 ELSE 0 END AS isOwner
        FROM items i
        ${where}
        ORDER BY i.created_at DESC
        LIMIT 200
        `
      )
      .all(...params) as unknown as PublicItemRow[];

    let resultItems = rows.map(publicItem);
    let matchMode: "recent" | "fuzzy" | "nearby" | "ai" = "recent";
    /**
     * 只给了地点时的结果。与 `resultItems` 互斥：有关键词走文字匹配，
     * 没有关键词但有地点才走距离排序。
     */
    let resultsByDistance:
      | Array<{ item: MatchableItem; distanceMeters: number }>
      | null = null;
    let aiMetadata: AiResponseMetadata = {
      configured: ai.enabled,
      requested: query.ai === "1",
      used: false,
      model: ai.enabled ? ai.model : null,
      message: null
    };

    if (keyword) {
      const fuzzyMatches = rankFuzzySearch(
        keyword,
        rows.map(aiCandidate),
        60,
        origin
      );
      matchMode = "fuzzy";
      resultItems = fuzzyMatches.map((match) => ({
        ...publicItem(
          rows.find((row) => row.id === match.item.id) as PublicItemRow
        ),
        relevanceScore: match.score,
        matchReason: match.reason
      }));
      aiMetadata.message = "已使用本地模糊匹配";

      if (query.ai === "1" && ai.enabled) {
        try {
          enforceRate(`ai-search:${userId ?? request.ip}`, 12, 10 * 60_000);
          const aiMatches = await ai.rank(
            { mode: "search", query: keyword },
            fuzzyMatches.slice(0, 12).map((match) => match.item)
          );
          const matchedById = new Map(
            resultItems.map((item) => [item.id, item])
          );
          resultItems = aiMatches.flatMap((match) => {
            const item = matchedById.get(match.id);
            if (!item) {
              return [];
            }
            return [
              {
                ...item,
                relevanceScore: Math.round(match.score * 100),
                matchReason: match.reason
              }
            ];
          });
          matchMode = "ai";
          aiMetadata = {
            ...aiMetadata,
            used: true,
            message: "已由 AI 按语义相关性重排"
          };
        } catch (error) {
          const rateLimited = error instanceof ApiError;
          request.log.warn(
            { message: rateLimited ? error.message : "AI 搜索调用失败" },
            "AI search fell back to local fuzzy matching"
          );
          aiMetadata.message = rateLimited
            ? "AI 调用过于频繁，已切换到本地模糊匹配"
            : "AI 暂不可用，已自动切换到本地模糊匹配";
        }
      } else if (query.ai === "1") {
        aiMetadata.message =
          "AI 尚未在服务端配置，已使用本地模糊匹配";
      }
    } else if (query.ai === "1") {
      aiMetadata.message = "请输入关键词后再使用 AI 语义搜索";
    } else if (origin) {
      /**
       * **只给了地点、没给关键词** —— 这是「看看我附近有什么」的主场景。
       *
       * 若不做这一步，请求会直接返回按时间倒序的全部结果，等于忽略了地点：
       * 用户明明说了「我在六教附近」，却拿到一堆无关的东西。
       */
      matchMode = "nearby";
      resultsByDistance = nearbyItems(
        origin,
        rows.map(aiCandidate),
        NEARBY_DEFAULT_RADIUS_METERS
      );
    }

    return {
      items: resultsByDistance
        ? resultsByDistance.map((entry) => ({
            ...publicItem(
              rows.find((row) => row.id === entry.item.id) as PublicItemRow
            ),
            // 距离一并返回，前端不必自己再算一遍，
            // 也避免前后端用了不同的公式而显示出不一致的数字。
            distanceMeters: Math.round(entry.distanceMeters)
          }))
        : resultItems,
      total: resultsByDistance
        ? resultsByDistance.length
        : resultItems.length,
      matchMode,
      near:
        nearSource === "none"
          ? null
          : {
              source: nearSource,
              label: nearLabel,
              radiusMeters: NEARBY_DEFAULT_RADIUS_METERS
            },
      ai: aiMetadata
    };
  });

  app.get("/api/items/:id/matches", async (request) => {
    const { id } = request.params as { id: string };
    const query = request.query as Record<string, string | undefined>;
    const userId = await resolveUserId(request, auth);
    const sourceDetail = await itemDetail(database, id, userId);
    if (!sourceDetail) {
      throw new ApiError(404, "没有找到这条信息", "NOT_FOUND");
    }
    const source = aiCandidate(sourceDetail);
    const candidates = await database
      .prepare(
        `
        SELECT
          i.id,
          i.type,
          i.title,
          i.category,
          i.location,
          i.occurred_at AS occurredAt,
          i.description,
          i.status,
          i.created_at AS createdAt,
          i.updated_at AS updatedAt,
          i.closed_at AS closedAt,
          i.latitude,
          i.longitude,
          i.coordinate_source AS coordinateSourceRaw,
          (
            SELECT url FROM item_images
            WHERE item_id = i.id
            ORDER BY sort_position ASC, id ASC
            LIMIT 1
          ) AS coverImage,
          (SELECT COUNT(*) FROM claims WHERE item_id = i.id) AS claimCount,
          CASE WHEN i.owner_user_id = ? THEN 1 ELSE 0 END AS isOwner
        FROM items i
        WHERE i.type <> ?
          AND i.status <> 'closed'
        ORDER BY i.occurred_at DESC
        LIMIT 200
        `
      )
      .all(userId ?? "", source.type) as unknown as PublicItemRow[];
    const localMatches = rankPossibleMatches(
      source,
      candidates.map(aiCandidate)
    );
    const localById = new Map(
      localMatches.map((match) => [
        match.item.id,
        {
          ...publicItem(
            candidates.find(
              (candidate) => candidate.id === match.item.id
            ) as PublicItemRow
          ),
          relevanceScore: match.score,
          matchReason: match.reason
        }
      ])
    );
    const aiRequested = query.ai !== "0";
    let resultItems = [...localById.values()];
    let matchMode: "fuzzy" | "ai" = "fuzzy";
    let aiMetadata: AiResponseMetadata = {
      configured: ai.enabled,
      requested: aiRequested,
      used: false,
      model: ai.enabled ? ai.model : null,
      message: "当前使用本地相似度匹配"
    };

    if (aiRequested && ai.enabled && localMatches.length > 0) {
      const candidateVersion = candidates
        .map((candidate) => `${candidate.id}:${candidate.updatedAt}`)
        .sort()
        .join(",");
      const cacheKey = [
        source.id,
        sourceDetail.updatedAt,
        ai.model,
        candidateVersion
      ].join("|");
      const cached = aiMatchCache.get(cacheKey);

      try {
        const recommendations =
          cached && cached.expiresAt > Date.now()
            ? cached.recommendations
            : await ai.rank(
                { mode: "match", source },
                localMatches.slice(0, 12).map((match) => match.item)
              );

        if (!cached || cached.expiresAt <= Date.now()) {
          aiMatchCache.set(cacheKey, {
            expiresAt: Date.now() + 10 * 60_000,
            recommendations
          });
        }

        resultItems = recommendations.flatMap((recommendation) => {
          const item = localById.get(recommendation.id);
          if (!item) {
            return [];
          }
          return [
            {
              ...item,
              relevanceScore: Math.round(recommendation.score * 100),
              matchReason: recommendation.reason
            }
          ];
        });
        matchMode = "ai";
        aiMetadata = {
          ...aiMetadata,
          used: true,
          message: "已由 AI 按公开线索语义匹配"
        };
      } catch (error) {
        request.log.warn(
          { message: "AI 自动匹配调用失败" },
          "AI match fell back to local similarity"
        );
        aiMetadata.message = "AI 暂不可用，已使用本地相似度匹配";
      }
    } else if (aiRequested && !ai.enabled) {
      aiMetadata.message =
        "AI 尚未在服务端配置，当前使用本地相似度匹配";
    }

    return {
      items: resultItems,
      total: resultItems.length,
      matchMode,
      ai: aiMetadata
    };
  });

  app.get("/api/items/:id", async (request) => {
    const { id } = request.params as { id: string };
    const userId = await resolveUserId(request, auth);
    return await itemDetail(database, id, userId);
  });

  app.post("/api/uploads", async (request) => {
    const userId = await resolveUserId(request, auth, true);
    enforceRate(`upload:${userId}`, 12, 10 * 60_000);

    const { dataUrl } = request.body as UploadInput;
    if (typeof dataUrl !== "string") {
      throw new ApiError(400, "请选择一张图片");
    }

    const match = dataUrl.match(
      /^data:image\/(png|jpeg|webp);base64,([a-zA-Z0-9+/=\s]+)$/
    );
    if (!match?.[1] || !match[2]) {
      throw new ApiError(400, "仅支持 PNG、JPEG 或 WebP 图片");
    }

    const mime = match[1];
    const buffer = Buffer.from(match[2].replace(/\s/g, ""), "base64");
    if (buffer.length > 1_500_000) {
      throw new ApiError(413, "图片压缩后仍需小于 1.5 MB");
    }

    // 扩展名与 MIME 一起交给存储后端：写对象存储时 ContentType 必须正确，
    // 否则浏览器/小程序可能当成二进制流下载而不是显示图片。
    const extension = mime === "jpeg" ? "jpg" : mime;
    const { url } = await imageStorage.save({
      buffer,
      extension,
      contentType: `image/${mime}`
    });

    return { url };
  });

  app.post("/api/items", async (request, reply) => {
    const userId = await resolveUserId(request, auth, true);
    enforceRate(`create-item:${userId}`, 6, 10 * 60_000);
    const body = (request.body ?? {}) as ItemInput;

    const type = parseItemType(body.type);
    const nfcAsset =
      body.nfcToken === undefined || body.nfcToken === null || body.nfcToken === ""
        ? null
        : await findAssetForPublish(database, body.nfcToken);
    if (nfcAsset && type !== "found") {
      throw new ApiError(400, "NFC 拾获入口只能发布招领信息", "NFC_FOUND_ONLY");
    }
    if (nfcAsset?.ownerUserId === userId) {
      throw new ApiError(400, "不能替自己的物品发布拾获招领，请使用拾获者账号", "NFC_OWNER_CANNOT_FOUND");
    }
    if (nfcAsset) {
      const duplicate = await database
        .prepare("SELECT id FROM items WHERE nfc_asset_id = ? AND owner_user_id = ?")
        .get(nfcAsset.id, userId);
      if (duplicate) {
        throw new ApiError(409, "你已经为这张标签发布过招领信息", "NFC_FOUND_DUPLICATE");
      }
    }

    // NFC 关联帖子的名称、类别和物主公开特征以绑定资料为准，避免客户端篡改关联含义。
    const title = nfcAsset?.name ?? requireText(body.title, "物品名称", 1);
    const category = nfcAsset?.category ?? parseCategory(body.category);
    const location = optionalText(body.location, DEFAULT_ITEM_LOCATION);
    const finderDescription = optionalText(body.description, "");
    const description = nfcAsset
      ? finderDescription
        ? `${nfcAsset.description}\n\n拾获者补充：${finderDescription}`
        : nfcAsset.description || DEFAULT_ITEM_DESCRIPTION
      : finderDescription || DEFAULT_ITEM_DESCRIPTION;
    const contactOwner = optionalText(
      body.contactOwner,
      DEFAULT_ITEM_CONTACT
    );
    const occurredAt = parseIsoDate(body.occurredAt);
    const submittedImages = parseImageUrls(body.imageUrls, uploadsDir);
    const imageUrls = nfcAsset?.imageUrl && !submittedImages.includes(nfcAsset.imageUrl)
      ? [nfcAsset.imageUrl, ...submittedImages].slice(0, 3)
      : submittedImages;
    const submittedCoordinates = parseCoordinatesOrFail(body.latitude, body.longitude);
    /*
     * 用户没在地图上选点时，退回用地点文字去字典里查一次。
     * 这不是给用户看的，而是为了让「附近」功能对只有文字描述的老式上报
     * 也能起作用 —— 同时**如实记下来**这是估算值。
     *
     * 地点字典来自 store（管理员可编辑），每次读缓存，不是启动快照。
     */
    const { coordinates, fromText: resolvedFromText } = resolveItemCoordinates(
      submittedCoordinates,
      location,
      await landmarkStore.list()
    );

    const id = randomUUID();
    const now = new Date().toISOString();

    // 用 transaction() 而不是手工 exec("BEGIN")：
    // 连接池下 BEGIN 与后续语句可能落在不同连接上，事务会完全失效。
    try {
      await database.transaction(async (tx) => {
      await tx
        .prepare(
          `
          INSERT INTO items (
            id, owner_user_id, type, title, category, location, occurred_at,
            description, contact_owner, status, created_at, updated_at,
            latitude, longitude, coordinate_source, nfc_asset_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)
          `
        )
        .run(
          id,
          userId,
          type,
          title,
          category,
          location,
          occurredAt,
          description,
          contactOwner,
          now,
          now,
          coordinates?.latitude ?? null,
          coordinates?.longitude ?? null,
          coordinateSourceForCreate(submittedCoordinates, resolvedFromText),
          nfcAsset?.id ?? null
        );

      if (nfcAsset) {
        await tx
          .prepare("UPDATE nfc_assets SET status = 'found', updated_at = ? WHERE id = ? AND status <> 'returned'")
          .run(now, nfcAsset.id);
      }

      const insertImage = tx.prepare(
        "INSERT INTO item_images (item_id, url, sort_position) VALUES (?, ?, ?)"
      );
      // 不能用 forEach：它不会等待异步的 run()，写入会被丢弃。
      for (const [index, url] of imageUrls.entries()) {
        await insertImage.run(id, url, index);
      }
      });
    } catch (error) {
      if (
        nfcAsset &&
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ER_DUP_ENTRY"
      ) {
        // 两个并发请求同时越过预检查时，唯一索引兜底，并仍返回业务化的 409。
        throw new ApiError(409, "你已经为这张标签发布过招领信息", "NFC_FOUND_DUPLICATE");
      }
      throw error;
    }

    return reply.code(201).send(await itemDetail(database, id, userId));
  });

  app.post("/api/items/:id/claims", async (request, reply) => {
    const userId = await resolveUserId(request, auth, true);
    enforceRate(`create-claim:${userId}`, 8, 10 * 60_000);
    const { id: itemId } = request.params as { id: string };
    const body = (request.body ?? {}) as ClaimInput;
    const description = requireText(body.description, "物品特征说明", 8, 500);
    const contact = requireText(body.contact, "联系方式", 3, 100);

    const item = await database
      .prepare("SELECT owner_user_id AS ownerUserId, status FROM items WHERE id = ?")
      .get(itemId) as
      | { ownerUserId: string; status: "open" | "contacted" | "closed" }
      | undefined;

    if (!item) {
      throw new ApiError(404, "没有找到这条信息", "NOT_FOUND");
    }
    if (item.ownerUserId === userId) {
      throw new ApiError(400, "不能申请自己发布的信息");
    }
    if (item.status === "closed") {
      throw new ApiError(409, "这条信息已经关闭");
    }

    const existing = await database
      .prepare(
        "SELECT id FROM claims WHERE item_id = ? AND applicant_user_id = ?"
      )
      .get(itemId, userId);
    if (existing) {
      throw new ApiError(409, "你已经申请过这条信息");
    }

    const claimId = randomUUID();
    const now = new Date().toISOString();

    // 申请与「把条目标记为已联系」必须一起成功，否则会出现
    // 有条目状态被改却没有对应申请的脏数据。
    await database.transaction(async (tx) => {
      await tx
        .prepare(
          `
          INSERT INTO claims (
            id, item_id, applicant_user_id, claim_description,
            applicant_contact, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
          `
        )
        .run(claimId, itemId, userId, description, contact, now, now);
      await tx
        .prepare(
          "UPDATE items SET status = 'contacted', updated_at = ? WHERE id = ? AND status = 'open'"
        )
        .run(now, itemId);
    });

    return reply.code(201).send({
      id: claimId,
      itemId,
      status: "pending",
      createdAt: now
    });
  });

  app.get("/api/me/items", async (request) => {
    const userId = await resolveUserId(request, auth, true);
    const rows = await database
      .prepare(
        `
        SELECT
          i.id,
          i.type,
          i.title,
          i.category,
          i.location,
          i.occurred_at AS occurredAt,
          i.description,
          i.status,
          i.created_at AS createdAt,
          i.updated_at AS updatedAt,
          i.closed_at AS closedAt,
          i.latitude,
          i.longitude,
          i.coordinate_source AS coordinateSourceRaw,
          (
            SELECT url FROM item_images
            WHERE item_id = i.id
            ORDER BY sort_position ASC, id ASC
            LIMIT 1
          ) AS coverImage,
          (SELECT COUNT(*) FROM claims WHERE item_id = i.id) AS claimCount,
          1 AS isOwner
        FROM items i
        WHERE i.owner_user_id = ?
        ORDER BY i.created_at DESC
        `
      )
      .all(userId) as unknown as PublicItemRow[];

    const claimsStatement = database.prepare(
      `
      SELECT
        id,
        claim_description AS description,
        applicant_contact AS contact,
        status,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM claims
      WHERE item_id = ?
      ORDER BY created_at DESC
      `
    );

    // 这里的 all() 是异步的，所以必须用 Promise.all 等所有查询完成。
    // 若直接把 `claimsStatement.all(row.id)` 放进 map 的返回值，
    // `claims` 会变成一串 Promise 对象而不是申请列表。
    const items = await Promise.all(
      rows.map(async (row) => ({
        ...row,
        claimCount: Number(row.claimCount),
        isOwner: true,
        claims: await claimsStatement.all(row.id)
      }))
    );

    return { items };
  });

  app.get("/api/me/claims", async (request) => {
    const userId = await resolveUserId(request, auth, true);
    const claims = await database
      .prepare(
        `
        SELECT
          c.id,
          c.item_id AS itemId,
          c.claim_description AS description,
          c.status,
          c.created_at AS createdAt,
          i.type AS itemType,
          i.title AS itemTitle,
          i.location AS itemLocation,
          i.status AS itemStatus
        FROM claims c
        JOIN items i ON i.id = c.item_id
        WHERE c.applicant_user_id = ?
        ORDER BY c.created_at DESC
        `
      )
      .all(userId);

    return { claims };
  });

  app.post("/api/me/claims/:id/contacted", async (request) => {
    const userId = await resolveUserId(request, auth, true);
    const { id } = request.params as { id: string };
    const claim = await database
      .prepare(
        `
        SELECT c.id, c.item_id AS itemId
        FROM claims c
        JOIN items i ON i.id = c.item_id
        WHERE c.id = ? AND i.owner_user_id = ?
        `
      )
      .get(id, userId) as { id: string; itemId: string } | undefined;

    if (!claim) {
      throw new ApiError(404, "没有找到这条申请", "NOT_FOUND");
    }

    const now = new Date().toISOString();
    await database
      .prepare(
        "UPDATE claims SET status = 'contacted', updated_at = ? WHERE id = ?"
      )
      .run(now, id);
    await database
      .prepare(
        "UPDATE items SET status = 'contacted', updated_at = ? WHERE id = ? AND status = 'open'"
      )
      .run(now, claim.itemId);

    return { ok: true };
  });

  /**
   * 编辑自己发布的信息。发布者可以修改全部公开字段与图片。
   * 已关闭的信息也允许修改，便于纠正错别字后再重新发布。
   */
  app.put("/api/items/:id", async (request) => {
    const userId = await resolveUserId(request, auth, true);
    enforceRate(`update-item:${userId}`, 20, 10 * 60_000);
    const { id } = request.params as { id: string };
    await requireOwnedItem(database, id, userId);
    const body = (request.body ?? {}) as ItemInput;

    const type = parseItemType(body.type);
    const title = requireText(body.title, "物品名称", 1);
    const category = parseCategory(body.category);
    const location = optionalText(body.location, DEFAULT_ITEM_LOCATION);
    const description = optionalText(
      body.description,
      DEFAULT_ITEM_DESCRIPTION
    );
    const contactOwner = optionalText(
      body.contactOwner,
      DEFAULT_ITEM_CONTACT
    );
    const occurredAt = parseIsoDate(body.occurredAt);
    const imageUrls = parseImageUrls(body.imageUrls, uploadsDir);
    const coordinates = parseCoordinatesOrFail(body.latitude, body.longitude);

    const previousImages = await database
      .prepare("SELECT url FROM item_images WHERE item_id = ?")
      .all(id) as Array<{ url: string }>;

    /*
     * 先把当前坐标与来源读出来，在 JavaScript 里判断来源该不该变。
     *
     * **不能把这个判断写进 UPDATE 的 SET 子句里。**
     * MySQL 的 `UPDATE ... SET` 是**从左到右求值**的，且引用列名时
     * 拿到的是**已经被前面赋值过的新值**。所以
     * `SET latitude = ?, ..., CASE WHEN latitude <=> ? ...`
     * 实际上在比较「新值 <=> 新值」，恒为真 —— 于是永远保留旧来源，
     * 「重新选点」根本不会把来源更新成 user，界面就一直把它当估算值。
     *
     * 这个坑静默且难查：SQL 看起来完全正确，本地也跑得通，
     * 只是结果永远走 THEN 分支。实测见提交说明。
     */
    const previous = await database
      .prepare(
        "SELECT latitude, longitude, coordinate_source AS source FROM items WHERE id = ?"
      )
      .get(id) as
      | { latitude: number | null; longitude: number | null; source: string | null }
      | undefined;

    /*
     * 第三个参数是「服务端从地点文字匹配出的坐标」。
     *
     * 用户编辑路径**不做**自动匹配（传 null），这是有意的：发布页会逼用户
     * 在图上选点，所以编辑时把坐标清空是一个明确的意图（「我不再标位置了」），
     * 不该被悄悄补一个估算点回去。
     */
    const coordinateSource = resolveEditedCoordinateSource(
      previous ?? null,
      coordinates,
      null
    );

    const now = new Date().toISOString();

    // 更新字段 + 重建图片列表必须原子：否则中途失败会留下
    // 「字段改了、图片却空了」的半截状态。
    await database.transaction(async (tx) => {
      await tx
        .prepare(
          `
          UPDATE items
          SET type = ?, title = ?, category = ?, location = ?,
              occurred_at = ?, description = ?, contact_owner = ?, updated_at = ?,
              latitude = ?, longitude = ?,
              coordinate_source = ?
          WHERE id = ?
          `
        )
        .run(
          type,
          title,
          category,
          location,
          occurredAt,
          description,
          contactOwner,
          now,
          coordinates?.latitude ?? null,
          coordinates?.longitude ?? null,
          coordinateSource,
          id
        );

      await tx.prepare("DELETE FROM item_images WHERE item_id = ?").run(id);
      const insertImage = tx.prepare(
        "INSERT INTO item_images (item_id, url, sort_position) VALUES (?, ?, ?)"
      );
      // 不能用 forEach：它不会等待异步的 run()。
      for (const [index, url] of imageUrls.entries()) {
        await insertImage.run(id, url, index);
      }
    });

    // 事务提交后再清理被移除的图片文件，避免回滚后文件已丢失。
    const kept = new Set(imageUrls);
    for (const image of previousImages) {
      if (kept.has(image.url)) {
        continue;
      }
      // 同一张图片可能被其他信息引用，仍有引用时不要删除。
      const stillReferenced = await database
        .prepare("SELECT 1 AS ok FROM item_images WHERE url = ? LIMIT 1")
        .get(image.url);
      if (stillReferenced) {
        continue;
      }
      removeUnreferencedLocalImages([image], uploadsDir);
    }

    return await itemDetail(database, id, userId);
  });

  /** 删除自己发布的信息。认领申请随外键级联删除。 */
  app.delete("/api/items/:id", async (request) => {
    const userId = await resolveUserId(request, auth, true);
    enforceRate(`delete-item:${userId}`, 20, 10 * 60_000);
    const { id } = request.params as { id: string };
    await requireOwnedItem(database, id, userId);

    const images = await database
      .prepare("SELECT url FROM item_images WHERE item_id = ?")
      .all(id) as Array<{ url: string }>;

    await database.prepare("DELETE FROM items WHERE id = ?").run(id);

    for (const image of images) {
      const stillReferenced = await database
        .prepare("SELECT 1 AS ok FROM item_images WHERE url = ? LIMIT 1")
        .get(image.url);
      if (stillReferenced) {
        continue;
      }
      removeUnreferencedLocalImages([image], uploadsDir);
    }

    return { ok: true };
  });

  app.post("/api/items/:id/close", async (request) => {
    const userId = await resolveUserId(request, auth, true);
    const { id } = request.params as { id: string };
    const item = await requireOwnedItem(database, id, userId);

    if (item.status !== "closed") {
      const now = new Date().toISOString();
      await database
        .prepare(
          "UPDATE items SET status = 'closed', closed_at = ?, updated_at = ? WHERE id = ?"
        )
        .run(now, now, id);
    }

    return { ok: true };
  });

  /* ------------------------------------------------------------------ */
  /* 管理页接口                                                          */
  /*                                                                     */
  /* 管理页能改、能删全站数据，所以不复用普通用户会话，而是独立口令。     */
  /* 未配置 ADMIN_TOKEN 时这些接口一律 401，不会退化成「无需口令」。      */
  /* ------------------------------------------------------------------ */

  /** 管理页是否可用（不需要口令，便于前端给出「去配置」的提示）。 */
  app.get("/api/admin/status", async () => ({
    configured: adminAuth.configured,
    // 只回布尔状态，绝不回显口令本身。
    message: adminAuth.configured
      ? "管理页已启用，请输入管理口令"
      : "服务端未配置 ADMIN_TOKEN，管理页未启用"
  }));

  /**
   * 校验管理口令。
   * 只回 { ok: true }，真正的鉴权在每个请求上独立做，
   * 前端不依赖这个接口来判断是否放行。
   */
  app.post("/api/admin/session", async (request) => {
    if (!adminAuth.configured) {
      throw new ApiError(
        503,
        "服务端未配置 ADMIN_TOKEN，管理页未启用",
        "ADMIN_NOT_CONFIGURED"
      );
    }

    // 口令是唯一凭据，限制尝试频率，避免被离线字典暴力猜解。
    enforceRate("admin-login:global", 10, 5 * 60_000);

    const body = (request.body ?? {}) as { token?: unknown };
    const token = typeof body.token === "string" ? body.token : "";
    if (!adminAuth.verify(token)) {
      throw new ApiError(401, "管理口令不正确", "ADMIN_UNAUTHORIZED");
    }
    return { ok: true };
  });

  /**
   * 管理接口的统一鉴权。
   *
   * 放在 `preHandler` 里而不是每个处理函数开头，是为了避免将来新增接口时
   * 漏掉鉴权——漏一个就是全库可改。
   */
  app.addHook("preHandler", async (request) => {
    const url = request.routeOptions?.url ?? "";
    // 只拦管理接口，且放行上面的状态/登录接口。
    if (!url.startsWith("/api/admin/")) {
      return;
    }
    if (url === "/api/admin/status" || url === "/api/admin/session") {
      return;
    }
    if (!adminAuth.configured) {
      throw new ApiError(
        503,
        "服务端未配置 ADMIN_TOKEN，管理页未启用",
        "ADMIN_NOT_CONFIGURED"
      );
    }
    if (!adminAuth.verify(readAdminToken(request.headers))) {
      throw new ApiError(401, "管理口令无效，请重新登录", "ADMIN_UNAUTHORIZED");
    }
  });

  /** 概览统计。 */
  app.get("/api/admin/stats", async () => {
    const one = async (sql: string): Promise<number> => {
      const row = (await database.prepare(sql).get()) as { c: number } | undefined;
      return Number(row?.c ?? 0);
    };

    // 这些查询互相独立，并发发出即可；连接池会各自分配连接。
    const [
      total,
      open,
      contacted,
      closed,
      lost,
      found,
      claimTotal,
      claimPending,
      users,
      images
    ] = await Promise.all([
      one("SELECT COUNT(*) c FROM items"),
      one("SELECT COUNT(*) c FROM items WHERE status = 'open'"),
      one("SELECT COUNT(*) c FROM items WHERE status = 'contacted'"),
      one("SELECT COUNT(*) c FROM items WHERE status = 'closed'"),
      one("SELECT COUNT(*) c FROM items WHERE type = 'lost'"),
      one("SELECT COUNT(*) c FROM items WHERE type = 'found'"),
      one("SELECT COUNT(*) c FROM claims"),
      one("SELECT COUNT(*) c FROM claims WHERE status <> 'contacted'"),
      one("SELECT COUNT(*) c FROM users"),
      one("SELECT COUNT(*) c FROM item_images")
    ]);

    const latest = (await database
      .prepare("SELECT MAX(created_at) m FROM items")
      .get()) as { m: string | null } | undefined;

    return {
      items: { total, open, contacted, closed, lost, found },
      claims: { total: claimTotal, pending: claimPending },
      users,
      images,
      latestCreatedAt: latest?.m ?? null
    };
  });

  /**
   * 管理页的信息列表。
   *
   * 与公开的 `GET /api/items` 不同，这里**默认包含已关闭的条目**——
   * 管理页要能看到全部数据，而不是只能看到还开放的。
   */
  app.get("/api/admin/items", async (request) => {
    const query = request.query as Record<string, string | undefined>;
    const all = query.all === "1";

    const status = query.status?.trim() ?? "";
    if (status && !["open", "contacted", "closed"].includes(status)) {
      throw new ApiError(400, "状态筛选值不支持", "BAD_REQUEST");
    }
    const type = query.type?.trim() ?? "";
    if (type && !["lost", "found"].includes(type)) {
      throw new ApiError(400, "类型筛选值不支持", "BAD_REQUEST");
    }

    const limit = Math.min(Math.max(Number(query.limit ?? 200) || 200, 1), 1000);

    const conditions: string[] = [];
    const params: Array<string | number> = [];
    if (status) {
      conditions.push("i.status = ?");
      params.push(status);
    }
    if (type) {
      conditions.push("i.type = ?");
      params.push(type);
    }
    const keyword = query.q?.trim() ?? "";
    if (keyword) {
      conditions.push(
        "(i.title LIKE ? OR i.description LIKE ? OR i.location LIKE ?)"
      );
      const like = `%${keyword}%`;
      params.push(like, like, like);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    const rows = await database
      .prepare(
        `
        SELECT
          i.id,
          i.type,
          i.title,
          i.category,
          i.location,
          i.occurred_at AS occurredAt,
          i.status,
          i.created_at AS createdAt,
          i.updated_at AS updatedAt,
          i.closed_at AS closedAt,
          i.contact_owner AS ownerContact,
          i.latitude,
          i.longitude,
          i.coordinate_source AS coordinateSourceRaw,
          (SELECT url FROM item_images WHERE item_id = i.id
             ORDER BY sort_position ASC, id ASC LIMIT 1) AS coverImage,
          (SELECT COUNT(*) FROM item_images WHERE item_id = i.id) AS imageCount,
          (SELECT COUNT(*) FROM claims WHERE item_id = i.id) AS claimCount
        FROM items i
        ${where}
        ORDER BY i.created_at DESC
        LIMIT ?
        `
      )
      .all(...params, limit) as Array<Record<string, unknown>>;

    // all=1 时不截断，供导出使用。
    const items = rows.map((row) => ({
      ...row,
      imageCount: Number(row.imageCount),
      claimCount: Number(row.claimCount)
    }));

    return {
      items: all ? items : items.slice(0, limit),
      total: items.length
    };
  });

  /** 单条详情（管理视角：含联系方式与全部认领申请）。 */
  app.get("/api/admin/items/:id", async (request) => {
    const { id } = request.params as { id: string };
    const detail = await adminItemDetail(database, id);

    const claims = await database
      .prepare(
        `
        SELECT id,
               claim_description AS description,
               applicant_contact AS contact,
               status,
               created_at AS createdAt
        FROM claims
        WHERE item_id = ?
        ORDER BY created_at DESC
        `
      )
      .all(id) as Array<Record<string, unknown>>;

    return { ...detail, claims };
  });

  /** 管理页编辑：可改内容，也可直接改状态。 */
  /**
   * 后台新建一条信息。
   *
   * ## 为什么要有这个接口
   *
   * 管理页此前只能查看、编辑、关闭、删除 —— **没有新建**。想往站点里放
   * 几条演示数据，只能假装成用户去调公开接口，绕门禁、还得自己有登录态。
   * 运营动作应当在后台完成。
   *
   * ## 与用户发布的区别
   *
   * - 归属：用户发布用登录态里的 user id；后台新建用一个固定的后台归属值，
   *   这样运营造的数据不会被误当成某个真实用户的发布（`items.owner_user_id`
   *   上没有外键，所以这个值不需要先在 `users` 里存在）。
   * - 其余校验、坐标自动匹配、坐标来源记录**完全共用**同一套函数，
   *   避免两条路径的行为漂移（线上那次「后台改一下坐标就没了」正是漂移）。
   */
  app.post("/api/admin/items", async (request, reply) => {
    const body = (request.body ?? {}) as ItemInput & { status?: unknown };

    const type = parseItemType(body.type);
    const title = requireText(body.title, "物品名称", 1);
    const category = parseCategory(body.category);
    const location = optionalText(body.location, DEFAULT_ITEM_LOCATION);
    const description = optionalText(
      body.description,
      DEFAULT_ITEM_DESCRIPTION
    );
    const contactOwner = optionalText(
      body.contactOwner,
      DEFAULT_ITEM_CONTACT
    );
    const occurredAt = parseIsoDate(body.occurredAt);
    const imageUrls = parseImageUrls(body.imageUrls, uploadsDir);
    const submittedCoordinates = parseCoordinatesOrFail(body.latitude, body.longitude);

    // 没给坐标就按地点文字自动匹配一个 —— 与用户发布同一条规则。
    const { coordinates, fromText } = resolveItemCoordinates(
      submittedCoordinates,
      location,
      await landmarkStore.list()
    );

    const requested =
      typeof body.status === "string" && body.status.trim()
        ? body.status.trim()
        : "open";
    if (!["open", "contacted", "closed"].includes(requested)) {
      throw new ApiError(400, "状态取值不支持", "BAD_REQUEST");
    }

    const id = randomUUID();
    const now = new Date().toISOString();

    await database.transaction(async (tx) => {
      await tx
        .prepare(
          `
          INSERT INTO items (
            id, owner_user_id, type, title, category, location, occurred_at,
            description, contact_owner, status, created_at, updated_at,
            latitude, longitude, coordinate_source
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `
        )
        .run(
          id,
          ADMIN_ITEM_OWNER_ID,
          type,
          title,
          category,
          location,
          occurredAt,
          description,
          contactOwner,
          requested,
          now,
          now,
          coordinates?.latitude ?? null,
          coordinates?.longitude ?? null,
          coordinateSourceForCreate(submittedCoordinates, fromText)
        );

      const insertImage = tx.prepare(
        "INSERT INTO item_images (item_id, url, sort_position) VALUES (?, ?, ?)"
      );
      for (const [index, url] of imageUrls.entries()) {
        await insertImage.run(id, url, index);
      }
    });

    return reply.code(201).send(await adminItemDetail(database, id));
  });

  app.put("/api/admin/items/:id", async (request) => {
    const { id } = request.params as { id: string };
    const exists = await database
      .prepare("SELECT status FROM items WHERE id = ?")
      .get(id) as { status: string } | undefined;
    if (!exists) {
      throw new ApiError(404, "没有找到这条信息", "NOT_FOUND");
    }

    const body = (request.body ?? {}) as ItemInput & { status?: unknown };
    const type = parseItemType(body.type);
    const title = requireText(body.title, "物品名称", 1);
    const category = parseCategory(body.category);
    const location = optionalText(body.location, DEFAULT_ITEM_LOCATION);
    const description = optionalText(
      body.description,
      DEFAULT_ITEM_DESCRIPTION
    );
    const contactOwner = optionalText(
      body.contactOwner,
      DEFAULT_ITEM_CONTACT
    );
    const occurredAt = parseIsoDate(body.occurredAt);
    const submittedCoordinates = parseCoordinatesOrFail(body.latitude, body.longitude);

    /*
     * 与用户端发布保持一致：没给坐标时，拿地点文字去字典里查一次。
     *
     * 之前后台编辑**不做**这件事，于是「改个错别字」之类的操作只要没回填
     * 坐标，原来有位置的条目就会变成 NULL —— 在地图上直接消失。
     * 管理员看到的是「这条明明填了地点，地图上却没有」。
     *
     * 记来源仍然叫 dictionary（估算），不会因为经过后台提交就升格成 user。
     */
    const { coordinates, fromText } = resolveItemCoordinates(
      submittedCoordinates,
      location,
      await landmarkStore.list()
    );

    const status =
      typeof body.status === "string" && body.status.trim()
        ? body.status.trim()
        : exists.status;
    if (!["open", "contacted", "closed"].includes(status)) {
      throw new ApiError(400, "状态取值不支持", "BAD_REQUEST");
    }

    const now = new Date().toISOString();
    // 状态与 closed_at 必须一起维护，否则「重开」后会留下关闭时间。
    const closedAt = status === "closed" ? (exists.status === "closed" ? null : now) : null;

    /*
     * 与用户编辑同一条规则：坐标没变就保留原来源。
     * 判断必须在 JS 里做，不能写进 SET 子句 —— 理由见
     * resolveEditedCoordinateSource 的注释（SET 从左到右求值）。
     */
    const previous = await database
      .prepare(
        "SELECT latitude, longitude, coordinate_source AS source FROM items WHERE id = ?"
      )
      .get(id) as {
      latitude: number | null;
      longitude: number | null;
      source: string | null;
    };
    // 传进「从地点文字匹配出的坐标」，让来源能区分「有人选了点」与
    // 「服务端按地名估的」—— 见 resolveEditedCoordinateSource 的注释。
    const coordinateSource = resolveEditedCoordinateSource(
      previous,
      coordinates,
      fromText?.coordinates ?? null
    );

    await database
      .prepare(
        `
        UPDATE items
        SET type = ?, title = ?, category = ?, location = ?, occurred_at = ?,
            description = ?, contact_owner = ?, status = ?,
            closed_at = COALESCE(?, closed_at), updated_at = ?,
            latitude = ?, longitude = ?,
            coordinate_source = ?
        WHERE id = ?
        `
      )
      .run(
        type,
        title,
        category,
        location,
        occurredAt,
        description,
        contactOwner,
        status,
        closedAt,
        now,
        coordinates?.latitude ?? null,
        coordinates?.longitude ?? null,
        coordinateSource,
        id
      );

    // 非关闭状态要显式清掉关闭时间。
    if (status !== "closed") {
      await database
        .prepare("UPDATE items SET closed_at = NULL WHERE id = ?")
        .run(id);
    }

    return await adminItemDetail(database, id);
  });

  /** 管理页关闭 / 重开。 */
  app.post("/api/admin/items/:id/status", async (request) => {
    const { id } = request.params as { id: string };
    const exists = await database
      .prepare("SELECT 1 AS ok FROM items WHERE id = ?")
      .get(id);
    if (!exists) {
      throw new ApiError(404, "没有找到这条信息", "NOT_FOUND");
    }

    const body = (request.body ?? {}) as { status?: unknown };
    const status = typeof body.status === "string" ? body.status.trim() : "";
    if (!["open", "contacted", "closed"].includes(status)) {
      throw new ApiError(400, "状态取值不支持", "BAD_REQUEST");
    }

    const now = new Date().toISOString();
    await database
      .prepare(
        "UPDATE items SET status = ?, closed_at = ?, updated_at = ? WHERE id = ?"
      )
      .run(status, status === "closed" ? now : null, now, id);

    return { ok: true, status };
  });

  /** 管理页删除：可删除任意条目（普通接口只能删自己的）。 */
  app.delete("/api/admin/items/:id", async (request) => {
    const { id } = request.params as { id: string };
    const exists = await database
      .prepare("SELECT 1 AS ok FROM items WHERE id = ?")
      .get(id);
    if (!exists) {
      throw new ApiError(404, "没有找到这条信息", "NOT_FOUND");
    }

    const images = await database
      .prepare("SELECT url FROM item_images WHERE item_id = ?")
      .all(id) as Array<{ url: string }>;

    // claims 通过外键级联删除。
    await database.prepare("DELETE FROM items WHERE id = ?").run(id);

    for (const image of images) {
      const stillReferenced = await database
        .prepare("SELECT 1 AS ok FROM item_images WHERE url = ? LIMIT 1")
        .get(image.url);
      if (stillReferenced) {
        continue;
      }
      removeUnreferencedLocalImages([image], uploadsDir);
    }

    return { ok: true };
  });

  /** 管理页查看全部认领申请（含联系方式）。 */
  app.get("/api/admin/claims", async () => {
    const claims = await database
      .prepare(
        `
        SELECT
          c.id,
          c.item_id AS itemId,
          i.title AS itemTitle,
          i.type AS itemType,
          c.claim_description AS description,
          c.applicant_contact AS contact,
          c.status,
          c.created_at AS createdAt
        FROM claims c
        LEFT JOIN items i ON i.id = c.item_id
        ORDER BY c.created_at DESC
        LIMIT 500
        `
      )
      .all();
    return { claims };
  });

  /** 标记认领已联系。 */
  app.post("/api/admin/claims/:id/contacted", async (request) => {
    const { id } = request.params as { id: string };
    const exists = await database
      .prepare("SELECT 1 AS ok FROM claims WHERE id = ?")
      .get(id);
    if (!exists) {
      throw new ApiError(404, "没有找到这条认领申请", "NOT_FOUND");
    }
    await database.prepare("UPDATE claims SET status = 'contacted' WHERE id = ?").run(id);
    return { ok: true };
  });

  /* ------------------------------------------------------------------ */
  /* 校园地点字典                                                        */
  /*                                                                     */
  /* 管理员在这里维护「地点名 → 坐标」，直接决定用户发布时自动匹配的     */
  /* 结果。改动落 `landmarks` 表，活过重新部署。                          */
  /* ------------------------------------------------------------------ */

  /** 地点列表。`source` 让界面能标出哪些是代码默认值、哪些是人改过的。 */
  app.get("/api/admin/landmarks", async () => ({
    landmarks: await landmarkStore.listEditable()
  }));

  app.post("/api/admin/landmarks", async (request, reply) => {
    const input = parseLandmarkInput(request.body);

    /*
     * 主键由服务端从名字推导，而不是让管理员自己填。
     *
     * 理由：id 是内部主键，让它暴露成输入框只会制造两类麻烦 ——
     * 重名（插入直接 500）和改 id（条目引用的 id 就断了）。
     * 管理员关心的是「这个地方叫什么、在哪」，不是主键长什么样。
     */
    const id = landmarkIdFromName(input.name);
    if (!id) {
      throw new ApiError(
        400,
        "地点名里没有可用的字符，请换一个写法（至少要有一个字母或数字）"
      );
    }

    const exists = await database
      .prepare("SELECT 1 AS ok FROM landmarks WHERE id = ?")
      .get(id);
    if (exists) {
      throw new ApiError(
        409,
        `已经有一个地点用了同一个标识（${id}），请把名字改得更具体一些`,
        "CONFLICT"
      );
    }

    await landmarkStore.create({ ...input, id });
    reply.code(201);
    return { id };
  });

  app.put("/api/admin/landmarks/:id", async (request) => {
    const { id } = request.params as { id: string };
    const input = parseLandmarkInput(request.body);

    /*
     * 改名**不改 id**。
     *
     * id 是别的数据引用它的锚点，改名时跟着变会让引用断开。
     * 而这里恰恰有个反例值得说明：id 一旦改了，历史条目的坐标已经落库，
     * 不会跟着错 —— 但「地点体检」里那些按 id 写的断言会失效，
     * 排查时会看到一堆对不上的东西。保持 id 稳定，改名才是安全的。
     */
    const updated = await landmarkStore.update(id, { ...input, id });
    if (!updated) {
      throw new ApiError(404, "没有找到这个地点", "NOT_FOUND");
    }
    return { ok: true };
  });

  app.delete("/api/admin/landmarks/:id", async (request) => {
    const { id } = request.params as { id: string };
    const removed = await landmarkStore.remove(id);
    if (!removed) {
      throw new ApiError(404, "没有找到这个地点", "NOT_FOUND");
    }
    /*
     * 这是**软删除**：写一个墓碑，不是真的删行。
     *
     * 直接删行会让播种在下次部署时把它当成「缺的默认地点」补回来 ——
     * 管理员删掉的地点过几天自己复活。墓碑同时让这个操作可撤销。
     */
    return { ok: true, restorable: true };
  });

  /** 撤销删除。 */
  app.post("/api/admin/landmarks/:id/restore", async (request) => {
    const { id } = request.params as { id: string };
    const restored = await landmarkStore.restore(id);
    if (!restored) {
      throw new ApiError(
        404,
        "没有找到这个地点，或者它本来就没被删除",
        "NOT_FOUND"
      );
    }
    return { ok: true };
  });

  /** CSV 导出。 */
  app.get("/api/admin/export.csv", async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    // 下载链接无法带自定义请求头，所以这里额外接受 query 里的口令。
    if (!adminAuth.verify(query.token ?? readAdminToken(request.headers))) {
      throw new ApiError(401, "管理口令无效，请重新登录", "ADMIN_UNAUTHORIZED");
    }

    const rows = await database
      .prepare(
        `
        SELECT
          i.id, i.type, i.title, i.category, i.location,
          i.occurred_at AS occurredAt, i.description, i.status,
          i.contact_owner AS contactOwner,
          i.created_at AS createdAt, i.updated_at AS updatedAt,
          i.closed_at AS closedAt,
          i.latitude,
          i.longitude,
          i.coordinate_source AS coordinateSourceRaw,
          (SELECT COUNT(*) FROM claims WHERE item_id = i.id) AS claimCount
        FROM items i
        ORDER BY i.created_at DESC
        `
      )
      .all() as Array<Record<string, unknown>>;

    const header = [
      "编号", "类型", "名称", "类别", "地点", "纬度", "经度", "坐标来源",
      "发生时间", "描述", "状态", "联系方式", "认领数", "创建时间", "更新时间",
      "关闭时间"
    ];
    const typeLabel = (v: unknown) => (v === "lost" ? "寻物" : "招领");
    const statusLabel = (v: unknown) =>
      v === "open" ? "寻找中" : v === "contacted" ? "已联系" : "已关闭";
    /*
     * 导出里带上坐标来源，管理页才能审数据质量：
     * 若一整列都是「地名估算」，说明几乎没人真的在地图上选点 ——
     * 那是「地图选点入口不好用」的信号，而不是数据本身的问题。
     */
    const sourceLabel = (v: unknown) =>
      v === "user" ? "用户选点" : v === "dictionary" ? "地名估算" : "";

    const csv = [
      header,
      ...rows.map((r) => [
        r.id, typeLabel(r.type), r.title, r.category, r.location,
        r.latitude ?? "", r.longitude ?? "", sourceLabel(r.coordinateSourceRaw),
        r.occurredAt, r.description, statusLabel(r.status), r.contactOwner,
        r.claimCount, r.createdAt, r.updatedAt, r.closedAt ?? ""
      ])
    ]
      .map((row) => row.map(csvCell).join(","))
      .join("\r\n");

    // BOM 让 Excel 正确识别 UTF-8，否则中文会乱码。
    reply
      .header("content-type", "text/csv; charset=utf-8")
      .header(
        "content-disposition",
        `attachment; filename="lost-and-found-${new Date().toISOString().slice(0, 10)}.csv"`
      );
    return `\uFEFF${csv}`;
  });

  attachStaticRoutes(app, uploadsDir, webDistDir);
  return app;
}
