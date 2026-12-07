import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { ApiError } from "./api-error.js";
import type { AppDatabase } from "./db.js";

export const NFC_AAR_PACKAGE = "com.tencent.mm";
const NFC_TOKEN_PATTERN = /^gxf_[A-Za-z0-9_-]{43}$/;
const NFC_PAGE_PATH = "/pages/publish/index";

/*
 * 标签里**只存一个 id**（凭证），不存任何物品信息。
 *
 * ## 为什么
 *
 * 1. **容量**。最常见的 NTAG213 只有 137 字节。把物品名/类别/描述也写进标签，
 *    光是固定开销就要 90 多字节，留给物品名的只剩十来个汉字，稍长的名字就写不下。
 *    只存 47 字节的凭证后，标签里还剩一大半空间，NTAG213 完全够用。
 * 2. **唯一事实来源**。物品信息只存在数据库里一处。物主改了名字、改了描述、
 *    换了照片，标签**不需要重写**就能生效 —— 标签只负责回答「这是哪一件物品」。
 *    否则「标签上写的」和「帖子里写的」两处各有一份，迟早会不一致。
 * 3. **隐私**。标签掉了被别人捡到、或被人随手读取，只能看到一个随机 id，
 *    看不到任何物品信息与物主线索。信息要经过服务端（且物品仍然有效）才拿得到。
 *
 * 登记时把物品信息连同这个 id 一起写进数据库；读标签时用 id 去数据库查。
 *
 * 因此标签的**语义内容**只有凭证本身，形如 `gxf_<43 位 base64url>`。
 *
 * 注意"语义内容"与"实际字节"的差别：小程序侧写入时会把它包成
 * `https://gxf.invalid/t/<凭证>` 这样一个网址。原因是微信自带的 URI 写入只接受
 * 合法网址（自己拼的原始 NDEF 记录会被它以 13012 拒绝），裸凭证不是网址。
 * 那个域名是 RFC 2606 保留的 `.invalid`，永不解析，纯粹是外壳 —— 服务端**不需要**
 * 知道这层外壳，也**不应该**开始依赖它：读卡时按"最后一段是凭证"解析即可。
 */
/**
 * 从旧格式的标签链接里取出凭证。
 *
 * 早先的版本把凭证写成链接（`https://nfc.guixun.local/t/<凭证>`）或微信官方
 * Scheme（`weixin://dl/business/?t=<凭证>`），两种都把它放在**最后一个
 * 斜杠或等号之后**，所以一条规则就能覆盖。
 *
 * 保留它是为了不让那些已经写出去、贴在实物上的标签直接失效。
 */
function tagTokenFromUri(uri: string): string | null {
  const candidate = uri.split(/[/=?&]/).filter(Boolean).pop() ?? "";
  return NFC_TOKEN_PATTERN.test(candidate) ? candidate : null;
}

/**
 * 写进标签的正文 —— 现在就是**凭证本身**。
 *
 * 保留 `gxf_` 前缀（4 字节）：它是没有任何含义的随机串，但前缀让「这是不是
 * 我们系统的标签」有一个便宜的判据，避免把别人标签上一段恰好像凭证的文字
 * 误认成我们的 id。
 */
export function composeTagText(tagToken: string): string {
  return tagToken;
}

/** 取标记行后面的内容；找不到标记时返回空串。 */
/**
 * 从标签内容里取出凭证（= 物品 id）。
 *
 * 标签里只有这一个值，所以判断很直接：整段内容去掉首尾空白后，是否**恰好**
 * 是一个合法凭证。用「恰好相等」而不是「从中搜出一个像凭证的串」是有意的：
 * 读卡器会把**任何人的**标签送过来，宽松匹配会让别人标签上碰巧出现的
 * `gxf_` + 43 位文字被当成我们的 id，进而查出别人的物品。
 *
 * 兼容旧标签：早先的版本写过 `https://nfc.guixun.local/t/<凭证>` 这类链接，
 * 用 `tagTokenFromUri` 兜一层，免得已经写出去的实物标签直接失效。
 *
 * **不抛异常** —— 读卡工具对坏数据要保持全失败安全。
 */
export function tagTokenFromTagText(tagText: string): string | null {
  const trimmed = tagText.trim();
  if (NFC_TOKEN_PATTERN.test(trimmed)) {
    return trimmed;
  }
  // 旧格式：链接形态，凭证在最后一段。
  return tagTokenFromUri(trimmed);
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
    /*
     * 「有可写内容」而不是「有官方 Scheme」。
     *
     * 写卡只依赖 `tagToken`（凭证会编进标签正文），与是否配置官方能力无关。
     * 所以这里**不能只看 `launchScheme`** —— 未配置时它是 NULL，小程序会把一张
     * 其实写得出来的标签显示成「待配置」，把可用的路径锁死。
     *
     * （字段名沿用 `hasLaunchScheme` 是为了不改动已在用的接口契约。）
     */
    hasLaunchScheme: Boolean(row.tagToken),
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
     * `launch_scheme` **只存官方 Scheme**：没有配置微信 NFC 能力时就是 NULL，
     * 不再往里塞任何自建链接（那条路已废）。
     *
     * 写卡完全不受影响 —— 真正写进标签的是 `writePayload.text`（**只有凭证**，
     * 物品信息在服务端），它与是否配置官方能力无关。`launch_scheme` 只决定
     * 「碰一下能不能自动拉起小程序」。
     *
     * 已配置但微信拒绝生成时仍然直接报错，不写出一个无法启动的假标签。
     */
    const launchScheme = schemes.configured ? await schemes.generate(tagToken) : null;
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
        text: composeTagText(tagToken),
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
   * 返回里最重要的是 **`text`**：要写进标签的正文，**只有凭证（物品 id）**。
   * 小程序把它写成一条 NDEF 文本记录。
   *
   * 标签里不放物品信息，所以物主改了名字或描述之后**不需要重写标签** ——
   * 那些字段只存在数据库一处，读标签时用 id 去查即可。
   */
  app.post("/api/me/nfc-assets/:id/write-payload", async (request) => {
    const userId = await resolveUser(request);
    enforceRate(`nfc-write-payload:${userId}`, 20, 10 * 60_000);
    const { id } = request.params as { id: string };
    const row = await findOwnedAsset(database, id, userId);
    const query = request.query as { refresh?: unknown };
    const refresh = query.refresh === "1";

    // 要写进标签的正文：**只有凭证**。物品信息在服务端，随名字/描述改动实时生效。
    const tagText = composeTagText(row.tagToken);

    /*
     * 刷新语义：`?refresh=1` 表示「我要重写这张标签」，于是重新生成官方 Scheme。
     * 不带 refresh 时就回用已存的值 —— 这个保证由「只在 refresh 时才 generate」
     * 直接给出，不需要额外的「已写卡就不改写」守卫（那个守卫会和 refresh 打架：
     * 刷新后应当回到 `pending`，守卫却会把它留在 `written`，让人以为没生效）。
     *
     * 未配置官方能力时不生成 Scheme、`scheme` 保持 null，**这不影响写卡**：
     * 真正写入的 `text` 与是否配置官方能力完全无关。
     */
    const launchScheme = schemes.configured && (refresh || !row.launchScheme)
      ? await schemes.generate(row.tagToken)
      : row.launchScheme;
    if (launchScheme !== row.launchScheme) {
      await database
        .prepare("UPDATE nfc_assets SET launch_scheme = ?, write_state = 'pending', updated_at = ? WHERE id = ?")
        .run(launchScheme, new Date().toISOString(), id);
    }
    return {
      token: row.tagToken,
      text: tagText,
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
       * 标签里只有一个 id，但历史上标签被写成过几种形态，都要能读：
       *   - 现在：正文就是凭证 `gxf_...`；
       *   - 旧版自建链接：`https://nfc.guixun.local/t/gxf_...`，从链接末尾取凭证；
       *   - 官方 Scheme：按 `launch_scheme` 精确匹配（它由微信生成，不可自行拼）。
       *
       * 必须**先**按凭证查、再按 Scheme 精确匹配：官方 Scheme 里也含凭证，
       * 但那条记录的 `tag_token` 与它未必对得上，按 Scheme 精确匹配才是权威。
       */
      const token = tagTokenFromTagText(query.scheme);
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
    /*
     * 一并把**标签正文**返回：小程序读卡后要用它预填「拾获招领」，
     * 而正文本来就存在标签上，这里只是把它回显出来。
     */
    return {
      asset: publicAsset(row),
      tagToken: row.tagToken,
      tagText: composeTagText(row.tagToken)
    };
  });
}
