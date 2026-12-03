import { getApiBaseUrl, useCloudContainer } from "../config";
import { describeRequestFailure } from "./request-failure";

const TOKEN_KEY = "guixun-session-token";
const EXPIRES_KEY = "guixun-session-expires";
const ANONYMOUS_KEY = "guixun-anonymous-user-id";

/**
 * 等待中的登录请求。多个页面同时发起请求时共用同一个登录过程，
 * 避免并发调用 `wx.login` 造成 code 被重复消费。
 */
let pendingLogin: Promise<string> | null = null;

export class SessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionError";
  }
}

/**
 * 设备临时身份。用于在首次登录时把此前以匿名方式发布的信息迁移到
 * 正式身份下，因此必须保持稳定、不要在登录后被清空。
 */
export function getOrCreateAnonymousId(): string {
  try {
    const existing = wx.getStorageSync<string>(ANONYMOUS_KEY);
    if (typeof existing === "string" && existing) {
      return existing;
    }
  } catch {
    // 读取失败时继续生成新的临时身份。
  }

  const id = `wx-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 12)}`;
  try {
    wx.setStorageSync(ANONYMOUS_KEY, id);
  } catch {
    // 写入失败不阻断流程，本次会话仍可用。
  }
  return id;
}

export function readSessionToken(): string {
  try {
    const token = wx.getStorageSync<string>(TOKEN_KEY);
    return typeof token === "string" ? token : "";
  } catch {
    return "";
  }
}

export function clearSession(): void {
  try {
    wx.removeStorageSync(TOKEN_KEY);
    wx.removeStorageSync(EXPIRES_KEY);
  } catch {
    // 清理失败时忽略，下次登录会覆盖。
  }
}

/** 会话是否仍然有效（带 5 分钟提前量，避免边界过期）。 */
function hasValidToken(): boolean {
  const token = readSessionToken();
  if (!token) {
    return false;
  }
  try {
    const expiresAt = wx.getStorageSync<string>(EXPIRES_KEY);
    if (typeof expiresAt === "string" && expiresAt) {
      const remaining = new Date(expiresAt).getTime() - Date.now();
      if (Number.isFinite(remaining) && remaining > 5 * 60_000) {
        return true;
      }
      return false;
    }
  } catch {
    // 没有过期时间时按有效处理，服务端仍会校验。
  }
  return true;
}

function requestLoginCode(): Promise<string> {
  return new Promise((resolve, reject) => {
    wx.login({
      success(result) {
        if (result.code) {
          resolve(result.code);
          return;
        }
        reject(new SessionError("微信登录没有返回 code"));
      },
      fail() {
        reject(new SessionError("微信登录失败，请重新进入小程序"));
      }
    });
  });
}

interface LoginPayload {
  token?: string;
  userId?: string;
  expiresAt?: string;
  mode?: string;
  error?: { code?: string; message?: string };
}

async function performLogin(): Promise<string> {
  const code = await requestLoginCode();
  const anonymousId = getOrCreateAnonymousId();

  let response: WechatMiniprogram.RequestSuccessCallbackResult<LoginPayload>;
  try {
    response = await new Promise((resolve, reject) => {
      wx.request<LoginPayload>({
        url: `${getApiBaseUrl()}/api/auth/login`,
        method: "POST",
        data: { code, anonymousId },
        timeout: 15000,
        header: { "content-type": "application/json" },
        success: resolve,
        fail(error) {
          reject(new SessionError(describeRequestFailure(error?.errMsg)));
        }
      });
    });
  } catch (error) {
    pendingLogin = null;
    throw error;
  }

  if (response.statusCode < 200 || response.statusCode >= 300) {
    pendingLogin = null;
    const message = response.data?.error?.message;
    throw new SessionError(message ?? "登录没有完成，请稍后再试");
  }

  const token = response.data?.token;
  if (typeof token !== "string" || !token) {
    pendingLogin = null;
    throw new SessionError("服务端没有返回会话令牌");
  }

  try {
    wx.setStorageSync(TOKEN_KEY, token);
    wx.setStorageSync(EXPIRES_KEY, response.data?.expiresAt ?? "");
  } catch {
    // 存储失败时令牌仍在本轮内存中使用，只是下次启动需要重新登录。
  }

  pendingLogin = null;
  return token;
}

/**
 * 确保存在可用会话，返回会话令牌。
 * 并发调用共用同一个登录过程。
 *
 * 云托管模式下返回空字符串：身份由云托管在请求头里注入 `X-WX-OPENID`，
 * 服务端直接就能拿到 openid，不需要 `wx.login` 换 code，也就不需要令牌。
 * 服务端对空令牌是接受的（见 apps/api/src/server.ts 的身份解析）。
 */
export function ensureSession(): Promise<string> {
  if (useCloudContainer()) {
    return Promise.resolve("");
  }
  if (hasValidToken()) {
    return Promise.resolve(readSessionToken());
  }
  if (!pendingLogin) {
    pendingLogin = performLogin();
  }
  return pendingLogin;
}

/** 强制重新登录，用于服务端返回会话过期时。 */
export function renewSession(): Promise<string> {
  if (useCloudContainer()) {
    // 云托管模式没有可续的令牌，身份由请求头决定，重试一次即可。
    return Promise.resolve("");
  }
  clearSession();
  pendingLogin = null;
  return ensureSession();
}
