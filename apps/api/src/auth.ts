import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.js";

/**
 * 会话有效期：30 天。
 * 校园活动场景下用户可能隔几天才回来，太短会频繁掉身份。
 */
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** 会话令牌长度（字节），转为十六进制后为 64 个字符。 */
const TOKEN_BYTES = 32;

const USER_ID_PATTERN = /^[a-zA-Z0-9-]{8,64}$/;

export interface LoginIdentity {
  userId: string;
  token: string;
  expiresAt: string;
  openid: string;
  /** 是否为开发模式的本地身份（未配置 AppID/AppSecret）。 */
  development: boolean;
}

export interface AuthService {
  /** 是否已配置真实的微信 code2Session 凭据。 */
  readonly wechatEnabled: boolean;
  /** 已配置的 AppID 后四位，便于确认配置是否生效；未配置时为 null。 */
  readonly appIdSuffix: string | null;
  /**
   * 用 `wx.login` 返回的 code 换取服务端会话。
   * `anonymousId` 是设备上已有的临时身份，用于把历史数据迁移到新身份。
   */
  login(code: string, anonymousId: string | null): Promise<LoginIdentity>;
  /**
   * 用已知的 openid 直接建立身份。
   *
   * 云托管模式下 openid 由云托管注入到请求头（`X-WX-OPENID`），服务端不需要
   * 再拿 code 去 `code2Session` 换，所以这条路既省一次网络往返，也不再需要
   * AppSecret。`anonymousId` 的用途与 `login` 相同。
   */
  identify(openid: string, anonymousId: string | null): Promise<string>;
  /** 用会话令牌解析出用户 ID；令牌无效或过期时返回 null。 */
  resolveToken(token: string): Promise<string | null>;
  /** 清理过期会话，返回删除条数。 */
  purgeExpiredSessions(): Promise<number>;
}

export function isValidLegacyUserId(value: string): boolean {
  return USER_ID_PATTERN.test(value);
}

function isoTimestamp(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

function createToken(): string {
  return randomBytes(TOKEN_BYTES).toString("hex");
}

/**
 * 开发模式下的稳定身份：由设备临时 ID 派生。
 * 同一个设备每次得到同一个 openid，从而让「我的记录」在调试期保持稳定。
 */
function developmentOpenId(seed: string): string {
  const digest = createHash("sha256").update(seed).digest("hex").slice(0, 32);
  return `dev-${digest}`;
}

interface WechatSessionResponse {
  openid?: string;
  session_key?: string;
  unionid?: string;
  errcode?: number;
  errmsg?: string;
}

export interface AuthEnvironment {
  WX_APPID?: string;
  WX_APPSECRET?: string;
}

/**
 * `code2Session` 的调用方式。
 * 抽出来是为了让真实的微信登录分支可以被测试覆盖——
 * 否则这条路径在拿到 AppSecret 之前完全是未执行过的代码。
 */
export type WechatFetch = (
  input: string | URL,
  init?: { signal?: AbortSignal }
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

/** 微信 code2Session 接口地址。 */
const CODE2SESSION_URL =
  "https://api.weixin.qq.com/sns/jscode2session";

export function createAuthService(
  database: AppDatabase,
  environment: AuthEnvironment = process.env,
  fetchImpl: WechatFetch = fetch as unknown as WechatFetch
): AuthService {
  const appId = environment.WX_APPID?.trim() ?? "";
  const appSecret = environment.WX_APPSECRET?.trim() ?? "";
  const wechatEnabled = Boolean(appId && appSecret);
  const appIdSuffix = appId.length >= 4 ? appId.slice(-4) : null;

  async function upsertUser(openid: string): Promise<string> {
    const existing = (await database
      .prepare("SELECT id FROM users WHERE openid = ?")
      .get(openid)) as { id: string } | undefined;
    if (existing) {
      return existing.id;
    }

    const id = randomUUID();
    const now = isoTimestamp();
    await database
      .prepare(
        "INSERT INTO users (id, openid, created_at, updated_at) VALUES (?, ?, ?, ?)"
      )
      .run(id, openid, now, now);
    return id;
  }

  async function issueSession(
    userId: string
  ): Promise<{ token: string; expiresAt: string }> {
    const token = createToken();
    const now = isoTimestamp();
    const expiresAt = isoTimestamp(SESSION_TTL_MS);
    await database
      .prepare(
        `
        INSERT INTO sessions (token, user_id, created_at, expires_at, last_seen_at)
        VALUES (?, ?, ?, ?, ?)
        `
      )
      .run(token, userId, now, expiresAt, now);
    return { token, expiresAt };
  }

  /**
   * 把匿名身份名下的历史数据迁移到正式身份。
   * 只在目标身份尚未拥有同名数据时执行，避免覆盖。
   */
  async function migrateAnonymousData(
    userId: string,
    anonymousId: string
  ): Promise<void> {
    if (!isValidLegacyUserId(anonymousId) || anonymousId === userId) {
      return;
    }

    const alreadyMigrated = (await database
      .prepare("SELECT id FROM users WHERE id = ?")
      .get(anonymousId)) as { id: string } | undefined;
    if (alreadyMigrated) {
      return;
    }

    await database
      .prepare("UPDATE items SET owner_user_id = ? WHERE owner_user_id = ?")
      .run(userId, anonymousId);
    await database
      .prepare(
        "UPDATE claims SET applicant_user_id = ? WHERE applicant_user_id = ?"
      )
      .run(userId, anonymousId);
    // NFC 物品也是用户资产，匿名身份升级时必须一起迁移。
    await database
      .prepare("UPDATE nfc_assets SET owner_user_id = ? WHERE owner_user_id = ?")
      .run(userId, anonymousId);
  }

  async function exchangeCodeForOpenId(code: string): Promise<string> {
    const url = new URL(CODE2SESSION_URL);
    url.searchParams.set("appid", appId);
    url.searchParams.set("secret", appSecret);
    url.searchParams.set("js_code", code);
    url.searchParams.set("grant_type", "authorization_code");

    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) {
      throw new Error(`微信登录服务返回 ${response.status}`);
    }

    const payload = (await response.json()) as WechatSessionResponse;
    if (payload.errcode) {
      throw new Error(
        `微信登录失败（${payload.errcode}）：${payload.errmsg ?? "未知原因"}`
      );
    }
    if (!payload.openid) {
      throw new Error("微信登录没有返回 openid");
    }
    return payload.openid;
  }

  return {
    wechatEnabled,
    appIdSuffix,

    async identify(openid, anonymousId) {
      if (!openid) {
        throw new Error("没有可用的 openid");
      }
      const userId = await upsertUser(openid);
      if (anonymousId) {
        await migrateAnonymousData(userId, anonymousId);
      }
      return userId;
    },

    async login(code, anonymousId) {
      if (wechatEnabled) {
        const openid = await exchangeCodeForOpenId(code);
        const userId = await upsertUser(openid);
        if (anonymousId) {
          await migrateAnonymousData(userId, anonymousId);
        }
        const session = await issueSession(userId);
        return {
          userId,
          openid,
          development: false,
          ...session
        };
      }

      // 开发模式：没有 AppSecret 时无法调用 code2Session。
      // 用设备临时 ID 派生一个稳定身份，让整条会话链路可以完整联调。
      const seed = anonymousId?.trim() || code;
      const openid = developmentOpenId(seed);
      const userId = await upsertUser(openid);
      if (anonymousId) {
        await migrateAnonymousData(userId, anonymousId);
      }
      const session = await issueSession(userId);
      return {
        userId,
        openid,
        development: true,
        ...session
      };
    },

    async resolveToken(token) {
      const row = (await database
        .prepare(
          "SELECT user_id AS userId, expires_at AS expiresAt FROM sessions WHERE token = ?"
        )
        .get(token)) as { userId: string; expiresAt: string } | undefined;

      if (!row) {
        return null;
      }
      if (new Date(row.expiresAt).getTime() <= Date.now()) {
        await database.prepare("DELETE FROM sessions WHERE token = ?").run(token);
        return null;
      }

      await database
        .prepare("UPDATE sessions SET last_seen_at = ? WHERE token = ?")
        .run(isoTimestamp(), token);
      return row.userId;
    },

    async purgeExpiredSessions() {
      const result = await database
        .prepare("DELETE FROM sessions WHERE expires_at <= ?")
        .run(isoTimestamp());
      return Number(result.changes);
    }
  };
}

export interface WechatConfigurationProbe {
  configured: boolean;
  appIdSuffix: string | null;
}

/**
 * 人类可读的登录模式说明，供启动日志使用。
 * 与 `/api/auth/status` 的 message 保持一致，避免两处文案漂移。
 */
export function describeLoginMode(
  environment: AuthEnvironment = process.env
): string {
  const probe = probeWechatConfiguration(environment);
  if (probe.configured) {
    return `微信 code2Session（AppID 尾号 ${probe.appIdSuffix ?? "????"}）`;
  }
  if (probe.appIdSuffix) {
    return `开发模式（已读取 AppID 尾号 ${probe.appIdSuffix}，但缺少 WX_APPSECRET）`;
  }
  return "开发模式（未配置 WX_APPID / WX_APPSECRET）";
}

/**
 * 只返回配置状态与 AppID 的后四位，便于确认配置是否正确而不泄漏凭据。
 *
 * `appIdSuffix` 只要填了 AppID 就会返回：AppSecret 缺失时也能确认
 * AppID 已经生效，否则「填了 AppID 却仍是开发模式」很难排查。
 */
export function probeWechatConfiguration(
  environment: AuthEnvironment = process.env
): WechatConfigurationProbe {
  const appId = environment.WX_APPID?.trim() ?? "";
  const appSecret = environment.WX_APPSECRET?.trim() ?? "";
  return {
    configured: Boolean(appId && appSecret),
    appIdSuffix: appId.length >= 4 ? appId.slice(-4) : null
  };
}
