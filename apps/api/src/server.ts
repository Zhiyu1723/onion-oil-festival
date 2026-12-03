import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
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
import { openDatabase, seedDemoData, type AppDatabase } from "./db.js";
import { decideGate } from "./gate.js";
import {
  createIdentityProvider,
  type AuthorizationStart,
  type IdentityProvider,
  type VisitorIdentity
} from "./identity.js";
import {
  rankFuzzySearch,
  rankPossibleMatches,
  type MatchableItem
} from "./matching.js";

const CATEGORIES = new Set([
  "证件卡包",
  "电子设备",
  "钥匙",
  "书籍资料",
  "衣物",
  "运动用品",
  "其他"
]);

/**
 * 导出是为了让测试能直接注入 `adminAuth`，
 * 而不必依赖 `process.env`（多测试并行时会互相干扰）。
 */
export interface BuildServerOptions {
  databasePath?: string;
  uploadsDir?: string;
  webDistDir?: string;
  seed?: boolean;
  logger?: boolean;
  ai?: AiService;
  auth?: AuthService;
  adminAuth?: AdminAuthService;
  /** 身份提供者。测试可直接注入，避免依赖 process.env。 */
  identityProvider?: IdentityProvider;
  /** 是否要求访客必须通过身份认证。缺省读 IDENTITY_REQUIRED。 */
  identityRequired?: boolean;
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
}

interface ClaimInput {
  description?: unknown;
  contact?: unknown;
}

interface UploadInput {
  dataUrl?: unknown;
}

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
  coverImage: string | null;
  claimCount: number;
  isOwner: number;
}

interface AiResponseMetadata {
  configured: boolean;
  requested: boolean;
  used: boolean;
  model: string | null;
  message: string | null;
}

class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly code = "BAD_REQUEST"
  ) {
    super(message);
  }
}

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
  maxLength: number
): string {
  if (typeof value !== "string") {
    throw new ApiError(400, `请填写${label}`);
  }

  const trimmed = value.trim();
  if (trimmed.length < minLength || trimmed.length > maxLength) {
    throw new ApiError(
      400,
      `${label}需为 ${minLength}–${maxLength} 个字符`
    );
  }
  return trimmed;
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
 * 校验图片地址，并返回磁盘上的文件名。
 * 只接受 `/uploads/<uuid>.<ext>` 形式，且文件必须真实存在，
 * 因此上传目录之外的路径无法被引用。
 */
function validateImageUrl(rawUrl: unknown, uploadsDir: string): string {
  if (typeof rawUrl !== "string") {
    throw new ApiError(400, "图片地址格式不正确");
  }

  const match = rawUrl.match(/^\/uploads\/([a-f0-9-]+\.(?:jpg|png|webp))$/);
  if (!match?.[1] || !existsSync(path.join(uploadsDir, match[1]))) {
    throw new ApiError(400, "图片地址无效，请重新上传");
  }
  return match[1];
}

/** 解析并校验图片地址列表，最多 3 张。 */
function parseImageUrls(value: unknown, uploadsDir: string): string[] {
  const requested = Array.isArray(value) ? value : [];
  if (requested.length > 3) {
    throw new ApiError(400, "最多上传 3 张图片");
  }
  requested.forEach((rawUrl) => validateImageUrl(rawUrl, uploadsDir));
  return requested as string[];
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
function requireOwnedItem(
  database: AppDatabase,
  itemId: string,
  userId: string
): OwnedItemRow {
  const item = database
    .prepare(
      "SELECT id, owner_user_id AS ownerUserId, status, title FROM items WHERE id = ?"
    )
    .get(itemId) as OwnedItemRow | undefined;

  if (!item) {
    throw new ApiError(404, "没有找到这条信息", "NOT_FOUND");
  }
  if (item.ownerUserId !== userId) {
    throw new ApiError(403, "只有发布者可以修改这条信息", "FORBIDDEN");
  }
  return item;
}

/**
 * 从请求中解析当前用户身份，优先级：
 *
 * 1. `Authorization: Bearer <token>` —— 由 `POST /api/auth/login` 签发的会话
 * 2. `x-user-id` —— 小程序未接入登录前的临时设备身份，保留向后兼容
 *
 * 两种方式解析出的都是同一个用户 ID，数据库结构不变。
 */
function resolveUserId(
  request: FastifyRequest,
  auth: AuthService,
  required: true
): string;
function resolveUserId(
  request: FastifyRequest,
  auth: AuthService,
  required?: false
): string | null;
function resolveUserId(
  request: FastifyRequest,
  auth: AuthService,
  required = false
): string | null {
  const authorization = request.headers.authorization;
  if (typeof authorization === "string" && authorization.startsWith("Bearer ")) {
    const token = authorization.slice("Bearer ".length).trim();
    if (!token) {
      throw new ApiError(401, "登录状态无效，请重新进入小程序", "UNAUTHORIZED");
    }
    const userId = auth.resolveToken(token);
    if (!userId) {
      throw new ApiError(401, "登录状态已过期，请重新进入小程序", "SESSION_EXPIRED");
    }
    return userId;
  }

  const header = request.headers["x-user-id"];
  const userId = Array.isArray(header) ? header[0] : header;

  if (!userId) {
    if (required) {
      throw new ApiError(401, "请先建立临时身份", "UNAUTHORIZED");
    }
    return null;
  }

  if (!isValidLegacyUserId(userId)) {
    throw new ApiError(401, "临时身份格式无效", "UNAUTHORIZED");
  }
  return userId;
}

/**
 * 访客是否持有**真实会话**，用于门禁判定。
 *
 * 只认 `Authorization: Bearer <token>`，**不认 `x-user-id`**。
 *
 * 这一点很关键：`x-user-id` 是接入登录前的临时设备身份，
 * 客户端可以随便填。如果用它判门禁，任何人伪造一个头部
 * 就能读到全库数据，门禁完全等于没有。
 * （这个漏洞是被 identity-api.test.ts 抓出来的。）
 */
function hasVisitorSession(request: FastifyRequest, auth: AuthService): boolean {
  const authorization = request.headers.authorization;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
    return false;
  }
  const token = authorization.slice("Bearer ".length).trim();
  return Boolean(token) && auth.resolveToken(token) !== null;
}

/**
 * 解析用于**归属**当前请求的用户 ID（不用于鉴权）。
 *
 * 有会话用会话身份；没有会话时回落到临时设备身份，
 * 仅供未启用门禁的本地调试与兼容旧数据使用。
 */
function readVisitorUserId(
  request: FastifyRequest,
  auth: AuthService
): string | null {
  const authorization = request.headers.authorization;
  if (typeof authorization === "string" && authorization.startsWith("Bearer ")) {
    const token = authorization.slice("Bearer ".length).trim();
    if (!token) {
      return null;
    }
    return auth.resolveToken(token);
  }

  const header = request.headers["x-user-id"];
  const userId = Array.isArray(header) ? header[0] : header;
  if (!userId || !isValidLegacyUserId(userId)) {
    return null;
  }
  return userId;
}

/**
 * 校验登录完成后要跳回的地址是不是本站。
 *
 * 不做这一步的话，`returnUrl` 就成了**开放重定向**：
 * 任何人都能构造一个指向本站的链接，登录成功后把人送去钓鱼站，
 * 而域名看起来完全可信。因此只接受同源地址。
 */
export function resolveSafeReturnUrl(
  returnUrl: unknown,
  publicOrigin: string
): string {
  const fallback = "/";
  if (typeof returnUrl !== "string" || !returnUrl.trim()) {
    return fallback;
  }

  let base: URL;
  try {
    base = new URL(publicOrigin);
  } catch {
    return fallback;
  }

  let target: URL;
  try {
    target = new URL(returnUrl, base);
  } catch {
    return fallback;
  }

  if (target.origin !== base.origin) {
    return fallback;
  }
  return `${target.pathname}${target.search}`;
}

function asBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

/**
 * 是否要求访客登录。
 *
 * 默认**开启**：默认拒绝比默认放行安全——漏配只会让人进不来（立刻发现），
 * 漏关则会让人直接读到全库数据（不会发现）。
 * 只有在明确设置 0/false 时才关闭，用于本地调试。
 */
export function readIdentityRequired(environment: NodeJS.ProcessEnv): boolean {
  const raw = environment.IDENTITY_REQUIRED?.trim().toLowerCase();
  if (raw === undefined || raw === "") {
    return true;
  }
  return !["0", "false", "no", "off"].includes(raw);
}

/** 给状态接口用的一句话说明，便于前端直接展示原因。 */
export function describeIdentityProvider(
  provider: Pick<IdentityProvider, "name" | "configured" | "missing">,
  required: boolean
): string {
  if (!provider.configured) {
    return `身份提供者 ${provider.name} 配置不完整，缺少：${provider.missing.join("、")}`;
  }
  if (!required) {
    return `身份提供者 ${provider.name} 已就绪，但门禁当前已关闭（IDENTITY_REQUIRED=0）`;
  }
  if (provider.name === "development") {
    return "当前使用本地开发身份：不校验真实校园身份，仅用于校内演示";
  }
  return "当前使用清华大学用户电子身份服务系统进行登录";
}

function publicItem(row: PublicItemRow) {
  return {
    ...row,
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
    description: item.description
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

function itemDetail(
  database: AppDatabase,
  itemId: string,
  userId: string | null
) {
  // 「是否为发布者」只决定联系方式是否可见：公开接口拿不到，发布者本人可以。
  // 管理页不是发布者，所以走 adminItemDetail，不能复用这里的过滤。
  const detail = readItemDetail(database, itemId, userId);
  return detail;
}

/**
 * 读出一条信息的完整字段。
 *
 * 联系方式单独查：只有 `ownerUserId` 与请求者一致（或调用方是管理页）时才回传。
 * 抽成独立函数是为了让 `itemDetail`（过滤）与 `adminItemDetail`（不过滤）
 * 共用同一段字段映射，避免两处 SQL 漂移。
 */
function readItemDetail(
  database: AppDatabase,
  itemId: string,
  userId: string | null,
  revealOwnerContact = false
) {
  const item = database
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
    .get(userId ?? "", itemId) as unknown as PublicItemRow | undefined;

  if (!item) {
    throw new ApiError(404, "没有找到这条信息", "NOT_FOUND");
  }

  const images = database
    .prepare(
      "SELECT url FROM item_images WHERE item_id = ? ORDER BY sort_position, id"
    )
    .all(itemId) as Array<{ url: string }>;

  // 联系方式只在请求者本人是发布者时返回，公开访问拿不到。
  let ownerContact: string | null = null;
  if (revealOwnerContact || asBoolean(item.isOwner)) {
    const owner = database
      .prepare("SELECT contact_owner AS contactOwner FROM items WHERE id = ?")
      .get(itemId) as { contactOwner: string } | undefined;
    ownerContact = owner?.contactOwner ?? null;
  }

  return {
    ...item,
    claimCount: Number(item.claimCount),
    isOwner: asBoolean(item.isOwner),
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
function adminItemDetail(database: AppDatabase, itemId: string) {
  return readItemDetail(database, itemId, null, true);
}

export async function buildServer(
  options: BuildServerOptions = {}
): Promise<FastifyInstance> {
  const databasePath =
    options.databasePath ??
    path.resolve(process.cwd(), "data", "lost-and-found.sqlite");
  const uploadsDir =
    options.uploadsDir ?? path.resolve(process.cwd(), "uploads");
  const webDistDir =
    options.webDistDir ?? path.resolve(import.meta.dirname, "../../web/dist");
  const database = openDatabase(databasePath);
  const ai = options.ai ?? createAiService();
  const auth = options.auth ?? createAuthService(database);
  const adminAuth = options.adminAuth ?? createAdminAuthService();
  const identityProvider = options.identityProvider ?? createIdentityProvider();
  const identityRequired =
    options.identityRequired ?? readIdentityRequired(process.env);

  /**
   * 已发起但未完成的登录流程。
   *
   * 记录 `state → 回跳地址`，用途有两个：
   *   1. 回调时不接受客户端传来的 returnUrl，只认服务端自己记下的那个，
   *      彻底断掉「改参数就把人送到别处」这条路；
   *   2. 校验 state 确实是我们发出去的（防 CSRF），并限制其有效期。
   */
  const pendingLogins = new Map<string, { returnUrl: string; expiresAt: number }>();
  const PENDING_LOGIN_TTL_MS = 10 * 60_000;

  function prunePendingLogins(): void {
    const now = Date.now();
    for (const [state, entry] of pendingLogins) {
      if (entry.expiresAt <= now) {
        pendingLogins.delete(state);
      }
    }
  }

  /**
   * 门禁启用却拿不到可用的身份提供者时**拒绝启动**，而不是继续跑。
   *
   * 否则会出现最糟的一种情况：服务正常起来、管理页也能开，
   * 但每个访客都被挡在门外且看不出原因。启动即报错，
   * 配合下面的提示，能直接把「缺哪个配置」指出来。
   */
  if (identityRequired && !identityProvider.configured) {
    throw new Error(
      `已启用访客门禁（IDENTITY_REQUIRED=1），但身份提供者 ` +
        `"${identityProvider.name}" 配置不完整，缺少：` +
        `${identityProvider.missing.join("、")}。` +
        `补齐配置后重启；或设 IDENTITY_REQUIRED=0 暂时关闭门禁。`
    );
  }

  // 门禁启用时默认不灌演示数据。
  //
  // 原因：seedDemoData 只在 items 为空时插入，所以「清空数据」之后
  // 一重启就会被重新灌满演示条目——用户以为清干净了，其实没有。
  // 需要演示数据时显式传 seed: true。
  if (options.seed ?? !identityRequired) {
    seedDemoData(database);
  }
  auth.purgeExpiredSessions();

  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 2 * 1024 * 1024
  });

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
    database.close();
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
    now: new Date().toISOString()
  }));

  app.get("/api/ai/status", async () => ({
    configured: ai.enabled,
    model: ai.enabled ? ai.model : null,
    provider: "openai-responses"
  }));

  /**
   * 访客门禁：未通过身份认证的请求一律拒绝。
   *
   * 注册在所有路由之前，并按「默认拒绝」判定（见 gate.ts）：
   * 将来新增的接口会自动受保护，不需要记得回来加一行。
   */
  app.addHook("preHandler", async (request) => {
    const decision = decideGate(request, {
      enabled: identityRequired,
      isAuthenticated: hasVisitorSession(request, auth)
    });
    if (!decision.allowed) {
      throw new ApiError(
        decision.status ?? 401,
        decision.message ?? "请先登录",
        decision.code ?? "IDENTITY_REQUIRED"
      );
    }
  });

  /**
   * 发起登录。
   *
   * 返回 `loginUrl` 而不是直接 302：微信小程序的 `web-view` 需要知道
   * 要打开哪个地址，无法跟随服务端的重定向。浏览器和 Web 端
   * 则用 `?redirect=1` 走正常跳转。
   */
  app.post("/api/auth/identity/start", async (request, reply) => {
    const body = (request.body ?? {}) as { returnUrl?: unknown; redirect?: unknown };
    enforceRate(`identity-start:${request.ip}`, 30, 5 * 60_000);

    const publicOrigin = `${request.protocol}://${request.headers.host ?? "localhost"}`;
    const returnUrl = resolveSafeReturnUrl(body.returnUrl, publicOrigin);

    let started: AuthorizationStart;
    try {
      started = await identityProvider.begin({ returnUrl });
    } catch (error) {
      request.log.error({ err: error }, "发起身份认证失败");
      throw new ApiError(
        503,
        "身份认证服务暂时不可用，请稍后重试",
        "IDENTITY_PROVIDER_UNAVAILABLE"
      );
    }

    if (started.kind === "complete") {
      const session = auth.loginWithIdentity(started.identity.openid, null);
      return {
        provider: identityProvider.name,
        completed: true,
        token: session.token,
        userId: session.userId,
        expiresAt: session.expiresAt,
        returnUrl
      };
    }

    prunePendingLogins();
    pendingLogins.set(started.state, {
      returnUrl,
      expiresAt: Date.now() + PENDING_LOGIN_TTL_MS
    });

    // 开发身份的跳转地址是相对路径，补全成绝对地址方便小程序直接打开。
    const loginUrl = started.url.startsWith("http")
      ? started.url
      : `${publicOrigin}${started.url}`;

    if (asBoolean(body.redirect)) {
      return reply.redirect(loginUrl);
    }

    return {
      provider: identityProvider.name,
      completed: false,
      state: started.state,
      loginUrl,
      returnUrl
    };
  });

  /**
   * 本地开发身份的「学校回调」等价物。
   *
   * 真实 CAS 会带着 ticket 跳回我们的 service 地址，这里模拟同一步骤，
   * 从而让「state 校验 → 票据校验 → 签发会话」这段真正属于我们的逻辑
   * 可以被完整跑通和测试。它不收集任何凭据。
   *
   * 支持两种响应方式，因为两类客户端的需要不同：
   *   - **GET**：浏览器跳转场景，签发后会 302 到 returnUrl（默认）；
   *     `?format=json` 时返回令牌，便于脚本联调。
   *   - **POST**：微信小程序场景。小程序无法跟随服务端重定向拿到最终
   *     地址，所以由它直接 POST 拿 JSON。
   *
   * 只把 POST 暴露给小程序是有意为之：GET 版本留在浏览器里，
   * 而 state 是一次性的，无论走哪条路都只能消费一次。
   */
  const completeIdentityLogin = async (
    request: FastifyRequest,
    reply: FastifyReply,
    payload: { state: string; ticket: string; format: "redirect" | "json" }
  ) => {
    const state = payload.state;
    const entry = pendingLogins.get(state);
    if (!entry || entry.expiresAt <= Date.now()) {
      pendingLogins.delete(state);
      throw new ApiError(400, "登录流程已失效，请重新发起登录", "LOGIN_EXPIRED");
    }

    let identity: VisitorIdentity;
    try {
      identity = await identityProvider.complete({ state, ticket: payload.ticket });
    } catch (error) {
      request.log.warn({ err: error }, "身份校验失败");
      // 票据错误则这次流程作废，避免用户反复重试同一个坏 state。
      pendingLogins.delete(state);
      throw new ApiError(401, "身份校验未通过", "IDENTITY_REJECTED");
    }

    pendingLogins.delete(state);
    const session = auth.loginWithIdentity(identity.openid, null);

    if (payload.format === "json") {
      return {
        provider: identity.provider,
        subject: identity.subject,
        token: session.token,
        userId: session.userId,
        expiresAt: session.expiresAt,
        returnUrl: entry.returnUrl
      };
    }

    // 浏览器路径：把令牌放在跳转地址的 hash 里。
    //
    // 用 hash 而不是 query：hash 不会进入服务端访问日志和 Referer，
    // 令牌不会因为一次日志留存而泄漏。前端脚本读取后应立即清除。
    const separator = entry.returnUrl.includes("?") ? "&" : "?";
    const target =
      `${entry.returnUrl}${separator}identity=${encodeURIComponent(identity.provider)}` +
      `#token=${session.token}`;
    return reply.redirect(target);
  };

  app.get("/api/auth/dev/complete", async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    return completeIdentityLogin(request, reply, {
      state: query.state?.trim() ?? "",
      ticket: query.ticket?.trim() ?? "",
      format: query.format === "json" ? "json" : "redirect"
    });
  });

  /**
   * 小程序用的 JSON 版本。
   *
   * POST 而不是 GET：GET 版本留在浏览器跳转路径上，
   * 分开后小程序不需要处理重定向，浏览器也不受影响。
   */
  app.post("/api/auth/dev/complete", async (request, reply) => {
    const body = (request.body ?? {}) as { state?: unknown; ticket?: unknown };
    enforceRate(`identity-complete:${request.ip}`, 40, 5 * 60_000);
    return completeIdentityLogin(request, reply, {
      state: typeof body.state === "string" ? body.state.trim() : "",
      ticket: typeof body.ticket === "string" ? body.ticket.trim() : "",
      format: "json"
    });
  });

  /**
   * 登录状态探测：小程序启动时先看服务端是否已配置真实微信登录、
   * 访客门禁是否开启、当前会话是否有效。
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
      identity: {
        provider: identityProvider.name,
        configured: identityProvider.configured,
        missing: identityProvider.missing,
        // 门禁是否开启：即使提供者可用，也可能被显式关掉。
        required: identityRequired,
        // 当前请求是否已经带着有效会话（不把临时设备身份算作已登录）。
        authenticated: hasVisitorSession(request, auth),
        message: describeIdentityProvider(identityProvider, identityRequired)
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

  app.get("/api/items", async (request) => {
    const query = request.query as Record<string, string | undefined>;
    const userId = resolveUserId(request, auth);
    const keyword = query.q?.trim() ?? "";
    const conditions: string[] = [];
    const params: Array<string | number> = [userId ?? ""];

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
    const rows = database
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
    let matchMode: "recent" | "fuzzy" | "ai" = "recent";
    let aiMetadata: AiResponseMetadata = {
      configured: ai.enabled,
      requested: query.ai === "1",
      used: false,
      model: ai.enabled ? ai.model : null,
      message: null
    };

    if (keyword) {
      const fuzzyMatches = rankFuzzySearch(keyword, rows.map(aiCandidate));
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
    }

    return {
      items: resultItems,
      total: resultItems.length,
      matchMode,
      ai: aiMetadata
    };
  });

  app.get("/api/items/:id/matches", async (request) => {
    const { id } = request.params as { id: string };
    const query = request.query as Record<string, string | undefined>;
    const userId = resolveUserId(request, auth);
    const sourceDetail = itemDetail(database, id, userId);
    const source = aiCandidate(sourceDetail);
    const candidates = database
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
    const userId = resolveUserId(request, auth);
    return itemDetail(database, id, userId);
  });

  app.post("/api/uploads", async (request) => {
    const userId = resolveUserId(request, auth, true);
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

    const extension = mime === "jpeg" ? "jpg" : mime;
    const filename = `${randomUUID()}.${extension}`;
    mkdirSync(uploadsDir, { recursive: true });
    writeFileSync(path.join(uploadsDir, filename), buffer);

    return {
      url: `/uploads/${filename}`
    };
  });

  app.post("/api/items", async (request, reply) => {
    const userId = resolveUserId(request, auth, true);
    enforceRate(`create-item:${userId}`, 6, 10 * 60_000);
    const body = (request.body ?? {}) as ItemInput;

    const type = parseItemType(body.type);
    const title = requireText(body.title, "物品名称", 2, 80);
    const category = parseCategory(body.category);
    const location = requireText(body.location, "地点", 2, 100);
    const description = requireText(body.description, "详细描述", 8, 1000);
    const contactOwner = requireText(body.contactOwner, "联系方式", 3, 100);
    const occurredAt = parseIsoDate(body.occurredAt);
    const imageUrls = parseImageUrls(body.imageUrls, uploadsDir);

    const id = randomUUID();
    const now = new Date().toISOString();
    database.exec("BEGIN");
    try {
      database
        .prepare(
          `
          INSERT INTO items (
            id, owner_user_id, type, title, category, location, occurred_at,
            description, contact_owner, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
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
          now
        );

      const insertImage = database.prepare(
        "INSERT INTO item_images (item_id, url, sort_position) VALUES (?, ?, ?)"
      );
      imageUrls.forEach((url, index) => insertImage.run(id, url, index));
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }

    return reply.code(201).send(itemDetail(database, id, userId));
  });

  app.post("/api/items/:id/claims", async (request, reply) => {
    const userId = resolveUserId(request, auth, true);
    enforceRate(`create-claim:${userId}`, 8, 10 * 60_000);
    const { id: itemId } = request.params as { id: string };
    const body = (request.body ?? {}) as ClaimInput;
    const description = requireText(body.description, "物品特征说明", 8, 500);
    const contact = requireText(body.contact, "联系方式", 3, 100);

    const item = database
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

    const existing = database
      .prepare(
        "SELECT id FROM claims WHERE item_id = ? AND applicant_user_id = ?"
      )
      .get(itemId, userId);
    if (existing) {
      throw new ApiError(409, "你已经申请过这条信息");
    }

    const claimId = randomUUID();
    const now = new Date().toISOString();
    database.exec("BEGIN");
    try {
      database
        .prepare(
          `
          INSERT INTO claims (
            id, item_id, applicant_user_id, claim_description,
            applicant_contact, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
          `
        )
        .run(claimId, itemId, userId, description, contact, now, now);
      database
        .prepare(
          "UPDATE items SET status = 'contacted', updated_at = ? WHERE id = ? AND status = 'open'"
        )
        .run(now, itemId);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }

    return reply.code(201).send({
      id: claimId,
      itemId,
      status: "pending",
      createdAt: now
    });
  });

  app.get("/api/me/items", async (request) => {
    const userId = resolveUserId(request, auth, true);
    const rows = database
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

    return {
      items: rows.map((row) => ({
        ...row,
        claimCount: Number(row.claimCount),
        isOwner: true,
        claims: claimsStatement.all(row.id)
      }))
    };
  });

  app.get("/api/me/claims", async (request) => {
    const userId = resolveUserId(request, auth, true);
    const claims = database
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
    const userId = resolveUserId(request, auth, true);
    const { id } = request.params as { id: string };
    const claim = database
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
    database
      .prepare(
        "UPDATE claims SET status = 'contacted', updated_at = ? WHERE id = ?"
      )
      .run(now, id);
    database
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
    const userId = resolveUserId(request, auth, true);
    enforceRate(`update-item:${userId}`, 20, 10 * 60_000);
    const { id } = request.params as { id: string };
    requireOwnedItem(database, id, userId);
    const body = (request.body ?? {}) as ItemInput;

    const type = parseItemType(body.type);
    const title = requireText(body.title, "物品名称", 2, 80);
    const category = parseCategory(body.category);
    const location = requireText(body.location, "地点", 2, 100);
    const description = requireText(body.description, "详细描述", 8, 1000);
    const contactOwner = requireText(body.contactOwner, "联系方式", 3, 100);
    const occurredAt = parseIsoDate(body.occurredAt);
    const imageUrls = parseImageUrls(body.imageUrls, uploadsDir);

    const previousImages = database
      .prepare("SELECT url FROM item_images WHERE item_id = ?")
      .all(id) as Array<{ url: string }>;

    const now = new Date().toISOString();
    database.exec("BEGIN");
    try {
      database
        .prepare(
          `
          UPDATE items
          SET type = ?, title = ?, category = ?, location = ?,
              occurred_at = ?, description = ?, contact_owner = ?, updated_at = ?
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
          id
        );

      database.prepare("DELETE FROM item_images WHERE item_id = ?").run(id);
      const insertImage = database.prepare(
        "INSERT INTO item_images (item_id, url, sort_position) VALUES (?, ?, ?)"
      );
      imageUrls.forEach((url, index) => insertImage.run(id, url, index));
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }

    // 事务提交后再清理被移除的图片文件，避免回滚后文件已丢失。
    const kept = new Set(imageUrls);
    for (const image of previousImages) {
      if (kept.has(image.url)) {
        continue;
      }
      // 同一张图片可能被其他信息引用，仍有引用时不要删除。
      const stillReferenced = database
        .prepare("SELECT 1 AS ok FROM item_images WHERE url = ? LIMIT 1")
        .get(image.url);
      if (stillReferenced) {
        continue;
      }
      try {
        const fileName = image.url.replace(/^\/uploads\//, "");
        rmSync(path.join(uploadsDir, fileName), { force: true });
      } catch {
        // 清理失败不影响编辑结果，最多留下一个孤儿文件。
      }
    }

    return itemDetail(database, id, userId);
  });

  /** 删除自己发布的信息。认领申请随外键级联删除。 */
  app.delete("/api/items/:id", async (request) => {
    const userId = resolveUserId(request, auth, true);
    enforceRate(`delete-item:${userId}`, 20, 10 * 60_000);
    const { id } = request.params as { id: string };
    requireOwnedItem(database, id, userId);

    const images = database
      .prepare("SELECT url FROM item_images WHERE item_id = ?")
      .all(id) as Array<{ url: string }>;

    database.prepare("DELETE FROM items WHERE id = ?").run(id);

    for (const image of images) {
      const stillReferenced = database
        .prepare("SELECT 1 AS ok FROM item_images WHERE url = ? LIMIT 1")
        .get(image.url);
      if (stillReferenced) {
        continue;
      }
      try {
        const fileName = image.url.replace(/^\/uploads\//, "");
        rmSync(path.join(uploadsDir, fileName), { force: true });
      } catch {
        // 忽略清理失败。
      }
    }

    return { ok: true };
  });

  app.post("/api/items/:id/close", async (request) => {
    const userId = resolveUserId(request, auth, true);
    const { id } = request.params as { id: string };
    const item = requireOwnedItem(database, id, userId);

    if (item.status !== "closed") {
      const now = new Date().toISOString();
      database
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
    const one = (sql: string): number =>
      Number((database.prepare(sql).get() as { c: number }).c);

    return {
      items: {
        total: one("SELECT COUNT(*) c FROM items"),
        open: one("SELECT COUNT(*) c FROM items WHERE status = 'open'"),
        contacted: one("SELECT COUNT(*) c FROM items WHERE status = 'contacted'"),
        closed: one("SELECT COUNT(*) c FROM items WHERE status = 'closed'"),
        lost: one("SELECT COUNT(*) c FROM items WHERE type = 'lost'"),
        found: one("SELECT COUNT(*) c FROM items WHERE type = 'found'")
      },
      claims: {
        total: one("SELECT COUNT(*) c FROM claims"),
        pending: one("SELECT COUNT(*) c FROM claims WHERE status <> 'contacted'")
      },
      users: one("SELECT COUNT(*) c FROM users"),
      images: one("SELECT COUNT(*) c FROM item_images"),
      latestCreatedAt:
        (database.prepare("SELECT MAX(created_at) m FROM items").get() as {
          m: string | null;
        }).m ?? null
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

    const rows = database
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
    const detail = adminItemDetail(database, id);

    const claims = database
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
  app.put("/api/admin/items/:id", async (request) => {
    const { id } = request.params as { id: string };
    const exists = database
      .prepare("SELECT status FROM items WHERE id = ?")
      .get(id) as { status: string } | undefined;
    if (!exists) {
      throw new ApiError(404, "没有找到这条信息", "NOT_FOUND");
    }

    const body = (request.body ?? {}) as ItemInput & { status?: unknown };
    const type = parseItemType(body.type);
    const title = requireText(body.title, "物品名称", 2, 80);
    const category = parseCategory(body.category);
    const location = requireText(body.location, "地点", 2, 100);
    const description = requireText(body.description, "详细描述", 8, 1000);
    const contactOwner = requireText(body.contactOwner, "联系方式", 3, 100);
    const occurredAt = parseIsoDate(body.occurredAt);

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

    database
      .prepare(
        `
        UPDATE items
        SET type = ?, title = ?, category = ?, location = ?, occurred_at = ?,
            description = ?, contact_owner = ?, status = ?,
            closed_at = COALESCE(?, closed_at), updated_at = ?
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
        id
      );

    // 非关闭状态要显式清掉关闭时间。
    if (status !== "closed") {
      database
        .prepare("UPDATE items SET closed_at = NULL WHERE id = ?")
        .run(id);
    }

    return adminItemDetail(database, id);
  });

  /** 管理页关闭 / 重开。 */
  app.post("/api/admin/items/:id/status", async (request) => {
    const { id } = request.params as { id: string };
    const exists = database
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
    database
      .prepare(
        "UPDATE items SET status = ?, closed_at = ?, updated_at = ? WHERE id = ?"
      )
      .run(status, status === "closed" ? now : null, now, id);

    return { ok: true, status };
  });

  /** 管理页删除：可删除任意条目（普通接口只能删自己的）。 */
  app.delete("/api/admin/items/:id", async (request) => {
    const { id } = request.params as { id: string };
    const exists = database
      .prepare("SELECT 1 AS ok FROM items WHERE id = ?")
      .get(id);
    if (!exists) {
      throw new ApiError(404, "没有找到这条信息", "NOT_FOUND");
    }

    const images = database
      .prepare("SELECT url FROM item_images WHERE item_id = ?")
      .all(id) as Array<{ url: string }>;

    // claims 通过外键级联删除。
    database.prepare("DELETE FROM items WHERE id = ?").run(id);

    for (const image of images) {
      const stillReferenced = database
        .prepare("SELECT 1 AS ok FROM item_images WHERE url = ? LIMIT 1")
        .get(image.url);
      if (stillReferenced) {
        continue;
      }
      try {
        const fileName = image.url.replace(/^\/uploads\//, "");
        rmSync(path.join(uploadsDir, fileName), { force: true });
      } catch {
        // 忽略清理失败。
      }
    }

    return { ok: true };
  });

  /** 管理页查看全部认领申请（含联系方式）。 */
  app.get("/api/admin/claims", async () => {
    const claims = database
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
    const exists = database
      .prepare("SELECT 1 AS ok FROM claims WHERE id = ?")
      .get(id);
    if (!exists) {
      throw new ApiError(404, "没有找到这条认领申请", "NOT_FOUND");
    }
    database.prepare("UPDATE claims SET status = 'contacted' WHERE id = ?").run(id);
    return { ok: true };
  });

  /** CSV 导出。 */
  app.get("/api/admin/export.csv", async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    // 下载链接无法带自定义请求头，所以这里额外接受 query 里的口令。
    if (!adminAuth.verify(query.token ?? readAdminToken(request.headers))) {
      throw new ApiError(401, "管理口令无效，请重新登录", "ADMIN_UNAUTHORIZED");
    }

    const rows = database
      .prepare(
        `
        SELECT
          i.id, i.type, i.title, i.category, i.location,
          i.occurred_at AS occurredAt, i.description, i.status,
          i.contact_owner AS contactOwner,
          i.created_at AS createdAt, i.updated_at AS updatedAt,
          i.closed_at AS closedAt,
          (SELECT COUNT(*) FROM claims WHERE item_id = i.id) AS claimCount
        FROM items i
        ORDER BY i.created_at DESC
        `
      )
      .all() as Array<Record<string, unknown>>;

    const header = [
      "编号", "类型", "名称", "类别", "地点", "发生时间",
      "描述", "状态", "联系方式", "认领数", "创建时间", "更新时间", "关闭时间"
    ];
    const typeLabel = (v: unknown) => (v === "lost" ? "寻物" : "招领");
    const statusLabel = (v: unknown) =>
      v === "open" ? "寻找中" : v === "contacted" ? "已联系" : "已关闭";

    const csv = [
      header,
      ...rows.map((r) => [
        r.id, typeLabel(r.type), r.title, r.category, r.location,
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
