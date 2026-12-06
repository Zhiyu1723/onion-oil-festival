import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { ApiError } from "./api-error.js";
import type { AppDatabase } from "./db.js";

export const NFC_AAR_PACKAGE = "com.tencent.mm";
const NFC_TOKEN_PATTERN = /^gxf_[A-Za-z0-9_-]{43}$/;
const NFC_PAGE_PATH = "/pages/publish/index";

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

/**
 * 写进标签的自建链接前缀（**降级方案的关键**）。
 *
 * 官方「NFC 标签调起小程序」能力要求小程序完成硬件设备接入并拿到 `model_id`，
 * 个人主体通常申请不到。但标签上**必须写点什么**「写卡」这个动作才成立。
 *
 * 所以未配置官方能力时改为写入一个**只作为凭证容器**的链接：小程序读到它之后
 * 把整串发给服务端解析出凭证，再跳发布页。也就是说这个网址**不需要能打开**——
 * 它不承担跳转职责，只承担「把凭证安全地带到手机」这一件事。
 *
 * 选择不产生费用的占位域名而不是真实云托管地址，是有意的：云托管的「公网访问」
 * 是**服务级开关**，打开后整个 API 都公网可达，别人碰一下标签就能在浏览器里
 * 拿到凭证。占位地址既不产生费用，也不暴露凭证。
 *
 * 以后真的拿到 `model_id`，配好环境变量就会自动改回官方 Scheme，无需改写标签逻辑。
 */
export const NFC_TAG_URI_BASE = "https://nfc.guixun.local";

/** 写进标签的自建链接。`gxf_...` 凭证的位置与官方 Scheme 的 `?t=` 之后一致。 */
export function buildNfcTagUri(tagToken: string): string {
  return `${NFC_TAG_URI_BASE}/t/${tagToken}`;
}

/**
 * 从标签里读到的链接中取出凭证。
 *
 * 同时兼容两种形态：
 *   - 官方 Scheme：`weixin://dl/business/?t=gxf_...`
 *   - 本项目降级链接：`https://nfc.guixun.local/t/gxf_...`
 * 两者都把凭证放在**最后一个斜杠或等号之后**，所以一条规则就能覆盖。
 */
export function tagTokenFromUri(uri: string): string | null {
  const candidate = uri.split(/[/=?&]/).filter(Boolean).pop() ?? "";
  return NFC_TOKEN_PATTERN.test(candidate) ? candidate : null;
}

function publicAsset(row: NfcAssetRow) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    description: row.description,
    imageUrl: row.imageUrl,
    status: row.status,
    writeState: row.writeState,
    /*
     * 「有可写内容」而不是「有官方 Scheme」。
     *
     * 未配置官方能力时我们仍然写自建链接，标签照样能写、能读，
     * 所以这里不能只认 `launchScheme` —— 那会让小程序把一张
     * 其实已经写好的标签显示成「还没写」。
     */
    hasLaunchScheme: Boolean(row.launchScheme) || Boolean(row.tagToken),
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
    : `缺少 ${missing.join("、")}，可先保存物品，但不能生成可碰一碰启动的标签`;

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
    /*
     * 配置缺失时允许先存资料：**写入内容回落到自建链接**，而不是留空。
     *
     * 留空会让「未配置也能用」自相矛盾 —— 小程序拿到 `scheme: null` 就没有
     * 任何可写内容，写卡按钮只能一直停在那里。回落之后写卡与读卡都能闭环，
     * 官方能力只是让标签多一个「碰一下自动拉起小程序」的加分项。
     *
     * 已配置但微信拒绝生成时仍然直接报错，不写出一个无法启动的假标签。
     */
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

  /** 取写入内容。若创建时未配置，这里会在配置补齐后补生成 Scheme。 */
  app.post("/api/me/nfc-assets/:id/write-payload", async (request) => {
    const userId = await resolveUser(request);
    enforceRate(`nfc-write-payload:${userId}`, 20, 10 * 60_000);
    const { id } = request.params as { id: string };
    const row = await findOwnedAsset(database, id, userId);
    const query = request.query as { refresh?: unknown };
    const refresh = query.refresh === "1";

    /*
     * 未配置官方能力**不是错误**，只是写不出「碰一下自动拉起小程序」的标签。
     * 下面回落到自建链接，所以写入内容永远取得到，写卡流程不会因为缺 model_id
     * 而中断 —— 这正是「降级为小程序内读写」能成立的前提。
     */
    const tagUri = buildNfcTagUri(row.tagToken);
    /*
     * 刷新语义：`?refresh=1` 表示「我要重写这张标签」，于是重新生成。
     * 不带 refresh 时就回用已存的内容，实物标签因此不会被无故改写 ——
     * 这个保证由「只在 refresh 时才 generate」直接给出，不需要额外的
     * 「已写卡就不改写」守卫（那个守卫会和 refresh 打架：刷新后应当回到
     * `pending`，守卫却会把它留在 `written`，让人以为没生效）。
     *
     * 未配置官方能力时不抛错，回落到自带凭证的自建链接，所以写入内容永远取得到。
     */
    const launchScheme = schemes.configured && (refresh || !row.launchScheme)
      ? await schemes.generate(row.tagToken)
      : (row.launchScheme ?? tagUri);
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
    /*
     * 这里只挡「确实没有可写内容」的历史数据（先取过写入内容、后又改版），
     * 不再因为「没配官方能力」就拒绝 —— 那种情况本来就会写入自建链接，
     * 拦下来等于把可用的降级路径锁死。提示重取即可，重取一定会拿到内容。
     */
    if (!row.launchScheme && !row.tagToken) {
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
   * 碰一碰后的物品解析。可用页面 query 中的 token，也可用小程序内读到的 Scheme。
   * 返回字段只有公开展示所需资料，绝不含物主 ID 或联系方式。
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
    } else if (typeof query.scheme === "string") {
      if (query.scheme.length > 2048) {
        throw new ApiError(400, "NFC Scheme 过长", "INVALID_NFC_SCHEME");
      }
      /*
       * 两种标签都要能读：
       *   - 自建降级链接：从链接里**解析出凭证**再按 `tag_token` 查；
       *   - 官方 Scheme：按 `launch_scheme` 精确匹配（它由微信生成，不可自行拼）。
       *
       * 之前这里只认 `weixin://`，结果自己写出去的自建链接读不回来 ——
       * 「不申请官方能力也能用」这条降级路径就断在这一行。
       */
      const token = tagTokenFromUri(query.scheme);
      row = token
        ? ((await database
            .prepare(`SELECT ${ASSET_COLUMNS} FROM nfc_assets WHERE tag_token = ?`)
            .get(token)) as NfcAssetRow | undefined)
        : ((await database
            .prepare(`SELECT ${ASSET_COLUMNS} FROM nfc_assets WHERE launch_scheme = ?`)
            .get(query.scheme)) as NfcAssetRow | undefined);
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
