import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { ApiError } from "./api-error.js";
import type { AppDatabase } from "./db.js";

export const NFC_AAR_PACKAGE = "com.tencent.mm";
const NFC_TOKEN_PATTERN = /^gxf_[A-Za-z0-9_-]{43}$/;
const NFC_PAGE_PATH = "/pages/publish/index";

/**
 * 写进标签的链接前缀。
 *
 * ## 为什么需要它（这个常量是「降级方案」的关键）
 *
 * 官方「NFC 标签调起小程序」能力要求小程序完成硬件设备接入并拿到 `model_id`，
 * 个人主体通常申请不到。但标签上**必须写点什么**，「写卡」这个动作才成立。
 *
 * 所以这里改为写入一个**只作为凭证容器**的链接：小程序读到它之后**在本地**解析出
 * 凭证，再跳发布页。也就是说这个网址**不需要能打开**——它不承担跳转职责，
 * 只承担「把凭证安全地带到手机」这一件事。
 *
 * 选择不开公网访问的占位域名而不是真实云托管地址，是有意的：
 * 云托管的「公网访问」是**服务级开关**，打开后整个 API 都公网可达，
 * 别人碰一下标签就能在浏览器里拿到凭证。占位地址不产生费用，也不暴露凭证。
 * 以后真的拿到 model_id，配好环境变量就会自动改回官方 Scheme，无需重写标签逻辑。
 */
export const NFC_TAG_URI_BASE = "https://nfc.guixun.local";

/** 写进标签的具体链接。`gxf_...` 凭证正好也在官方 Scheme 的 `?t=` 之后，两边规则一致。 */
export function buildNfcTagUri(tagToken: string): string {
  return `${NFC_TAG_URI_BASE}/t/${tagToken}`;
}

/**
 * 从标签里读到的链接中取出凭证。
 *
 * 同时兼容两种历史形态：
 *   - 官方 Scheme：`weixin://dl/business/?t=gxf_...`
 *   - 本项目降级链接：`https://nfc.guixun.local/t/gxf_...`
 * 两者都把凭证放在**最后一个斜杠或等号之后**，所以一条规则就能覆盖。
 */
export function tagTokenFromUri(uri: string): string | null {
  const candidate = uri.split(/[/=?&]/).filter(Boolean).pop() ?? "";
  return NFC_TOKEN_PATTERN.test(candidate) ? candidate : null;
}


export type NfcAssetStatus = "active" | "lost" | "found" | "returned";
export type NfcWriteState = "pending" | "written";

export interface NfcAssetRow {
  id: string;
  ownerUserId: string;
  tagToken: string;
  launchScheme: string | null;
  name: string;
  category: string;
  description: string;
  imageUrl: string | null;
  status: NfcAssetStatus;
  writeState: NfcWriteState;
  createdAt: string;
  updatedAt: string;
  lastWrittenAt: string | null;
}

const ASSET_COLUMNS = `
  id,
  owner_user_id AS ownerUserId,
  tag_token AS tagToken,
  launch_scheme AS launchScheme,
  name,
  category,
  description,
  image_url AS imageUrl,
  status,
  write_state AS writeState,
  created_at AS createdAt,
  updated_at AS updatedAt,
  last_written_at AS lastWrittenAt
`;

function publicAsset(row: NfcAssetRow) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    description: row.description,
    imageUrl: row.imageUrl,
    status: row.status,
    writeState: row.writeState,
    hasLaunchScheme: Boolean(row.launchScheme),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastWrittenAt: row.lastWrittenAt
  };
}

function requiredText(
  value: unknown,
  label: string,
  minLength: number,
  maxLength: number
): string {
  if (typeof value !== "string") {
    throw new ApiError(400, `请填写${label}`);
  }
  const text = value.trim();
  if (text.length < minLength || text.length > maxLength) {
    throw new ApiError(400, `${label}需为 ${minLength}–${maxLength} 个字符`);
  }
  return text;
}

function createTagToken(): string {
  return `gxf_${randomBytes(32).toString("base64url")}`;
}

function parseTagToken(value: unknown): string {
  if (typeof value !== "string" || !NFC_TOKEN_PATTERN.test(value)) {
    throw new ApiError(400, "NFC 标签凭证格式不正确", "INVALID_NFC_TOKEN");
  }
  return value;
}

/* ------------------------------------------------------------------ */
/* 微信 generateNFCScheme                                             */
/* ------------------------------------------------------------------ */

interface NfcFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type NfcFetch = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  }
) => Promise<NfcFetchResponse>;

export interface NfcSchemeService {
  /** model_id、AppID 与 AppSecret 是否齐全。 */
  readonly configured: boolean;
  readonly configurationMessage: string;
  /** 为一个物品标签生成长期有效的 NFC 专用 Scheme。 */
  generate(tagToken: string): Promise<string>;
}

interface WechatErrorPayload {
  errcode?: number;
  errmsg?: string;
}

interface AccessTokenPayload extends WechatErrorPayload {
  access_token?: string;
  expires_in?: number;
}

interface NfcSchemePayload extends WechatErrorPayload {
  openlink?: string;
}

/**
 * 微信 NFC 专用 Scheme 服务。
 *
 * 普通 URL Scheme 有 30 天有效期，不能写进长期贴在物品上的标签。
 * 这里调用的是官方 generateNFCScheme：标签 Scheme 不受该期限限制，
 * 但小程序必须完成硬件设备接入、申请“NFC 标签调起小程序”能力并取得 model_id。
 *
 * **申请不到时的行为**：本服务只是「标签里写官方 Scheme」这一条路，
 * 它不可用并不影响写卡与读取——`write-payload` 会回落为自带凭证的普通链接，
 * 由小程序在小程序内读卡（见 NFC_TAG_URI_BASE）。所以这里返回 configured=false
 * 只表示「碰一下不能自动拉起小程序」，不表示功能不可用。
 */
export function createNfcSchemeService(
  environment: NodeJS.ProcessEnv = process.env,
  fetchImpl: NfcFetch = fetch as unknown as NfcFetch
): NfcSchemeService {
  const appId = environment.WX_APPID?.trim() ?? "";
  const appSecret = environment.WX_APPSECRET?.trim() ?? "";
  const modelId = environment.WX_NFC_MODEL_ID?.trim() ?? "";
  const envVersion = environment.WX_NFC_ENV_VERSION?.trim() || "release";
  const sn = environment.WX_NFC_SN?.trim() ?? "";
  const configured = Boolean(appId && appSecret && modelId);
  const missing = [
    !appId ? "WX_APPID" : "",
    !appSecret ? "WX_APPSECRET" : "",
    !modelId ? "WX_NFC_MODEL_ID" : ""
  ].filter(Boolean);
  const configurationMessage = configured
    ? "微信 NFC Scheme 已配置"
    : `缺少 ${missing.join("、")}，无法生成「碰一下自动拉起小程序」的官方标签；` +
      `仍可正常写入并在小程序内读取（标签内为自带凭证的链接）`;

  let cachedToken: { value: string; expiresAt: number } | null = null;
  let tokenRequest: Promise<string> | null = null;

  async function fetchAccessToken(): Promise<string> {
    if (cachedToken && cachedToken.expiresAt > Date.now()) {
      return cachedToken.value;
    }
    if (tokenRequest) {
      return await tokenRequest;
    }

    tokenRequest = (async () => {
      const url = new URL("https://api.weixin.qq.com/cgi-bin/token");
      url.searchParams.set("grant_type", "client_credential");
      url.searchParams.set("appid", appId);
      url.searchParams.set("secret", appSecret);
      const response = await fetchImpl(url.toString(), {
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) {
        throw new ApiError(502, "微信调用凭证服务暂时不可用", "WECHAT_NFC_UNAVAILABLE");
      }
      const payload = (await response.json()) as AccessTokenPayload;
      if (!response.ok || payload.errcode || !payload.access_token) {
        throw new ApiError(
          502,
          `微信调用凭证获取失败${payload.errcode ? `（${payload.errcode}）` : ""}，请检查 AppID 与 AppSecret`,
          "WECHAT_NFC_AUTH_FAILED"
        );
      }
      const expiresIn = Math.max(600, Number(payload.expires_in) || 7200);
      cachedToken = {
        value: payload.access_token,
        expiresAt: Date.now() + (expiresIn - 300) * 1000
      };
      return payload.access_token;
    })();

    try {
      return await tokenRequest;
    } finally {
      tokenRequest = null;
    }
  }

  return {
    configured,
    configurationMessage,
    async generate(tagToken) {
      if (!configured) {
        throw new ApiError(503, configurationMessage, "NFC_NOT_CONFIGURED");
      }
      const token = parseTagToken(tagToken);
      if (!["develop", "trial", "release"].includes(envVersion)) {
        throw new ApiError(
          500,
          "WX_NFC_ENV_VERSION 只能是 develop、trial 或 release",
          "NFC_CONFIGURATION_ERROR"
        );
      }
      const accessToken = await fetchAccessToken();
      const response = await fetchImpl(
        `https://api.weixin.qq.com/wxa/generatenfcscheme?access_token=${encodeURIComponent(accessToken)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model_id: modelId,
            ...(sn ? { sn } : {}),
            jump_wxa: {
              path: NFC_PAGE_PATH,
              query: `nfc=${token}`,
              env_version: envVersion
            }
          }),
          signal: AbortSignal.timeout(8000)
        }
      );
      if (!response.ok) {
        throw new ApiError(502, "微信 NFC Scheme 服务暂时不可用", "WECHAT_NFC_UNAVAILABLE");
      }
      const payload = (await response.json()) as NfcSchemePayload;
      if (payload.errcode || !payload.openlink?.startsWith("weixin://")) {
        throw new ApiError(
          502,
          `微信 NFC Scheme 生成失败${payload.errcode ? `（${payload.errcode}）` : ""}，请检查 model_id、设备能力审核与小程序发布状态`,
          "WECHAT_NFC_SCHEME_FAILED"
        );
      }
      return payload.openlink;
    }
  };
}

/* ------------------------------------------------------------------ */
/* 数据查询与路由                                                      */
/* ------------------------------------------------------------------ */

async function findOwnedAsset(
  database: AppDatabase,
  id: string,
  userId: string
): Promise<NfcAssetRow> {
  const row = (await database
    .prepare(`SELECT ${ASSET_COLUMNS} FROM nfc_assets WHERE id = ?`)
    .get(id)) as NfcAssetRow | undefined;
  if (!row) {
    throw new ApiError(404, "没有找到这个 NFC 物品", "NFC_ASSET_NOT_FOUND");
  }
  if (row.ownerUserId !== userId) {
    throw new ApiError(403, "只能管理自己的 NFC 物品", "FORBIDDEN");
  }
  return row;
}

/** 给发布接口使用：标签必须存在，且物主尚未把它标记为已找回。 */
export async function findAssetForPublish(
  database: AppDatabase,
  rawToken: unknown
): Promise<NfcAssetRow> {
  const token = parseTagToken(rawToken);
  const row = (await database
    .prepare(`SELECT ${ASSET_COLUMNS} FROM nfc_assets WHERE tag_token = ?`)
    .get(token)) as NfcAssetRow | undefined;
  if (!row) {
    throw new ApiError(404, "这张 NFC 标签未绑定物品或已经解绑", "NFC_ASSET_NOT_FOUND");
  }
  if (row.status === "returned") {
    throw new ApiError(409, "物主已标记找回，这张标签不再接受新的招领信息", "NFC_ASSET_RETURNED");
  }
  return row;
}

interface AssetInput {
  name?: unknown;
  category?: unknown;
  description?: unknown;
  imageUrl?: unknown;
}

interface RegisterNfcRoutesOptions {
  database: AppDatabase;
  schemes: NfcSchemeService;
  resolveUser(request: FastifyRequest): Promise<string>;
  parseCategory(value: unknown): string;
  validateImageUrl(value: unknown): string;
  enforceRate(key: string, limit: number, windowMs: number): void;
}

function parseAssetInput(
  body: AssetInput,
  options: Pick<RegisterNfcRoutesOptions, "parseCategory" | "validateImageUrl">
): { name: string; category: string; description: string; imageUrl: string | null } {
  const imageUrl =
    body.imageUrl === null || body.imageUrl === undefined || body.imageUrl === ""
      ? null
      : options.validateImageUrl(body.imageUrl);
  return {
    name: requiredText(body.name, "物品名称", 2, 80),
    category: options.parseCategory(body.category),
    description: requiredText(body.description, "公开辨认特征", 4, 500),
    imageUrl
  };
}

export function registerNfcRoutes(
  app: FastifyInstance,
  options: RegisterNfcRoutesOptions
): void {
  const { database, schemes, resolveUser, enforceRate } = options;

  app.get("/api/nfc/status", async () => ({
    configured: schemes.configured,
    message: schemes.configurationMessage,
    aarPackage: NFC_AAR_PACKAGE
  }));

  /** 物主的物品列表，附每个物品关联的公开招领帖子。 */
  app.get("/api/me/nfc-assets", async (request) => {
    const userId = await resolveUser(request);
    const rows = (await database
      .prepare(
        `SELECT ${ASSET_COLUMNS} FROM nfc_assets WHERE owner_user_id = ? ORDER BY created_at DESC LIMIT 100`
      )
      .all(userId)) as NfcAssetRow[];
    const foundStatement = database.prepare(`
      SELECT id, title, location, status, created_at AS createdAt
      FROM items WHERE nfc_asset_id = ? ORDER BY created_at DESC LIMIT 20
    `);
    const assets = await Promise.all(
      rows.map(async (row) => ({
        ...publicAsset(row),
        foundItems: await foundStatement.all(row.id)
      }))
    );
    return {
      assets,
      configuration: {
        configured: schemes.configured,
        message: schemes.configurationMessage
      }
    };
  });

  /** 先保存物品并取得标签凭证；配置齐全时同时取得 NFC 专用 Scheme。 */
  app.post("/api/nfc-assets", async (request, reply) => {
    const userId = await resolveUser(request);
    enforceRate(`nfc-create:${userId}`, 12, 10 * 60_000);
    const input = parseAssetInput((request.body ?? {}) as AssetInput, options);
    const id = randomUUID();
    const tagToken = createTagToken();
    // 已配置时生成官方 Scheme；未配置时回落为自带凭证的普通链接，
    // 保证「录入完就能写卡」——写卡本身不需要微信设备能力。
    // 已配置但微信拒绝生成时直接报错，不写出一个无法启动的假标签。
    const launchScheme = schemes.configured
      ? await schemes.generate(tagToken)
      : buildNfcTagUri(tagToken);
    const now = new Date().toISOString();
    await database
      .prepare(`
        INSERT INTO nfc_assets (
          id, owner_user_id, tag_token, launch_scheme, name, category, description,
          image_url, status, write_state, created_at, updated_at, last_written_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 'pending', ?, ?, NULL)
      `)
      .run(
        id,
        userId,
        tagToken,
        launchScheme,
        input.name,
        input.category,
        input.description,
        input.imageUrl,
        now,
        now
      );
    const row = await findOwnedAsset(database, id, userId);
    return reply.code(201).send({
      asset: publicAsset(row),
      writePayload: {
        token: tagToken,
        scheme: launchScheme,
        aarPackage: NFC_AAR_PACKAGE
      },
      configuration: {
        configured: schemes.configured,
        message: schemes.configurationMessage
      }
    });
  });

  app.get("/api/me/nfc-assets/:id", async (request) => {
    const userId = await resolveUser(request);
    const { id } = request.params as { id: string };
    return { asset: publicAsset(await findOwnedAsset(database, id, userId)) };
  });

  /** 编辑资料不需要重写标签：Scheme 只含随机凭证，物品资料始终在服务端读取。 */
  app.put("/api/me/nfc-assets/:id", async (request) => {
    const userId = await resolveUser(request);
    enforceRate(`nfc-update:${userId}`, 30, 10 * 60_000);
    const { id } = request.params as { id: string };
    await findOwnedAsset(database, id, userId);
    const input = parseAssetInput((request.body ?? {}) as AssetInput, options);
    await database
      .prepare(`
        UPDATE nfc_assets
        SET name = ?, category = ?, description = ?, image_url = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(input.name, input.category, input.description, input.imageUrl, new Date().toISOString(), id);
    return { asset: publicAsset(await findOwnedAsset(database, id, userId)) };
  });

  /**
   * 取写入内容。
   *
   * 已配置 `model_id` 时生成官方 NFC Scheme；未配置时**回落为自带凭证的普通链接**，
   * 保证「写卡」这个动作在没有 model_id 的情况下也能完成（见 NFC_TAG_URI_BASE）。
   *
   * ## 关于 refresh
   *
   * `launch_scheme` **就是读卡时用来查物品的字段**（见 /api/nfc/resolve）。
   * 一旦标签已经写出去，再改这个字段，那张实物标签就立刻失效、无法再被解析。
   * 所以这里由服务端守住「已写卡就不再换」这条不变量：
   *
   *   - 写卡状态已是 written → 无论 refresh 与否，都原样返回，绝不改写；
   *   - 还没写过 → 允许生成/刷新，避免把 trial 期的 Scheme 长期留在标签上。
   *
   * 把这条规则放在服务端而不是让每个调用方记得别传 refresh，
   * 是因为调用方（小程序、后台、脚本）都不该知道这个字段的物理含义。
   */
  app.post("/api/me/nfc-assets/:id/write-payload", async (request) => {
    const userId = await resolveUser(request);
    enforceRate(`nfc-write-payload:${userId}`, 20, 10 * 60_000);
    const { id } = request.params as { id: string };
    const row = await findOwnedAsset(database, id, userId);
    const query = request.query as { refresh?: unknown };
    const refresh = query.refresh === "1";
    const tagUri = buildNfcTagUri(row.tagToken);
    // 标签已经写出去过：原样返回，不生成、不改写，保证实物标签持续有效。
    const alreadyWritten = row.writeState === "written" && Boolean(row.launchScheme);
    // 已写卡：原样返回，绝不改写。
    // 未写卡且已配置：首次生成，或按 refresh 重新生成（避免把 trial 期的 Scheme
    // 长期留在标签上）。未配置：回落到自带凭证的链接。
    const needsGeneration =
      schemes.configured && !alreadyWritten && (refresh || !row.launchScheme);
    const launchScheme = alreadyWritten
      ? (row.launchScheme as string)
      : needsGeneration
        ? await schemes.generate(row.tagToken)
        : row.launchScheme ?? tagUri;
    // 这里没有「未配置就报错」的分支：未配置时上面会回落到 tagUri，
    // 所以写入内容永远取得到，写卡流程不会因为缺 model_id 而中断。
    if (launchScheme !== row.launchScheme) {
      await database
        .prepare("UPDATE nfc_assets SET launch_scheme = ?, write_state = 'pending', updated_at = ? WHERE id = ?")
        .run(launchScheme, new Date().toISOString(), id);
    }
    return {
      token: row.tagToken,
      scheme: launchScheme,
      aarPackage: NFC_AAR_PACKAGE,
      configuration: {
        configured: schemes.configured,
        message: schemes.configurationMessage
      }
    };
  });

  /** 只有真实写卡成功后才调用；pending 与 written 因此不会混淆。 */
  app.post("/api/me/nfc-assets/:id/confirm-write", async (request) => {
    const userId = await resolveUser(request);
    const { id } = request.params as { id: string };
    const row = await findOwnedAsset(database, id, userId);
    const body = (request.body ?? {}) as { token?: unknown };
    if (parseTagToken(body.token) !== row.tagToken) {
      throw new ApiError(403, "标签凭证与这个物品不匹配", "NFC_TOKEN_MISMATCH");
    }
    if (!row.launchScheme) {
      // 正常情况下 write-payload 一定会写入（官方 Scheme 或降级链接）。
      // 落到这里只可能是「先取过写入内容再改版」的历史数据，提示重取即可。
      throw new ApiError(409, "标签写入内容还没有生成，请先重新获取写入内容", "NFC_SCHEME_MISSING");
    }
    const now = new Date().toISOString();
    await database
      .prepare("UPDATE nfc_assets SET write_state = 'written', last_written_at = ?, updated_at = ? WHERE id = ?")
      .run(now, now, id);
    return { asset: publicAsset(await findOwnedAsset(database, id, userId)) };
  });

  app.post("/api/me/nfc-assets/:id/status", async (request) => {
    const userId = await resolveUser(request);
    const { id } = request.params as { id: string };
    await findOwnedAsset(database, id, userId);
    const body = (request.body ?? {}) as { status?: unknown };
    if (body.status !== "active" && body.status !== "lost" && body.status !== "returned") {
      throw new ApiError(400, "物品状态只能改为使用中、已丢失或已找回");
    }
    await database
      .prepare("UPDATE nfc_assets SET status = ?, updated_at = ? WHERE id = ?")
      .run(body.status, new Date().toISOString(), id);
    return { asset: publicAsset(await findOwnedAsset(database, id, userId)) };
  });

  /** 解绑只撤销标签与个人物品的关联，已有公开招领帖子不会因此被删。 */
  app.delete("/api/me/nfc-assets/:id", async (request) => {
    const userId = await resolveUser(request);
    enforceRate(`nfc-delete:${userId}`, 20, 10 * 60_000);
    const { id } = request.params as { id: string };
    await findOwnedAsset(database, id, userId);
    await database.transaction(async (tx) => {
      await tx.prepare("UPDATE items SET nfc_asset_id = NULL WHERE nfc_asset_id = ?").run(id);
      await tx.prepare("DELETE FROM nfc_assets WHERE id = ?").run(id);
    });
    return { ok: true };
  });

  /**
   * 读取标签后的物品解析。可用页面 query 中的**凭证**，也可用小程序读到的**完整标签链接**。
   * 返回字段只有公开展示所需资料，绝不含物主 ID 或联系方式。
   *
   * 两种入参对应两种写入形态：官方 NFC Scheme，或降级用的自带凭证链接
   * （见 NFC_TAG_URI_BASE）。前者按整串匹配 launch_scheme，后者同样按整串匹配。
   */
  app.get("/api/nfc/resolve", async (request) => {
    const userId = await resolveUser(request);
    enforceRate(`nfc-resolve:${userId}`, 60, 10 * 60_000);
    const query = request.query as { token?: unknown; scheme?: unknown };
    let row: NfcAssetRow | undefined;
    if (query.token) {
      row = (await database
        .prepare(`SELECT ${ASSET_COLUMNS} FROM nfc_assets WHERE tag_token = ?`)
        .get(parseTagToken(query.token))) as NfcAssetRow | undefined;
    } else if (
      typeof query.scheme === "string" &&
      (query.scheme.startsWith("weixin://") || query.scheme.startsWith("https://"))
    ) {
      // 两种形态都按原样匹配 launch_scheme：官方 Scheme，或降级用的自带凭证链接。
      // 占位域名的链接同样能命中，因为它本来就是按原样存进去的。
      if (query.scheme.length > 2048) {
        throw new ApiError(400, "NFC 标签内容过长", "INVALID_NFC_SCHEME");
      }
      row = (await database
        .prepare(`SELECT ${ASSET_COLUMNS} FROM nfc_assets WHERE launch_scheme = ?`)
        .get(query.scheme)) as NfcAssetRow | undefined;
    } else {
      throw new ApiError(400, "缺少有效的 NFC 标签参数", "INVALID_NFC_TOKEN");
    }
    if (!row) {
      throw new ApiError(404, "这张 NFC 标签未绑定物品或已经解绑", "NFC_ASSET_NOT_FOUND");
    }
    if (row.status === "returned") {
      throw new ApiError(409, "这个物品已由物主标记找回", "NFC_ASSET_RETURNED");
    }
    return { asset: publicAsset(row), tagToken: row.tagToken };
  });
}
