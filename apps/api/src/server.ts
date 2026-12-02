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

interface BuildServerOptions {
  databasePath?: string;
  uploadsDir?: string;
  webDistDir?: string;
  seed?: boolean;
  logger?: boolean;
  ai?: AiService;
  auth?: AuthService;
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

function asBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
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
  if (asBoolean(item.isOwner)) {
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

  if (options.seed ?? true) {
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
   * 登录状态探测：小程序启动时先看服务端是否已配置真实微信登录，
   * 以及自己的地址是否还是占位域名。
   */
  app.get("/api/auth/status", async () => {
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
          : "未配置 WX_APPID / WX_APPSECRET，使用开发模式本地会话"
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

  attachStaticRoutes(app, uploadsDir, webDistDir);
  return app;
}
