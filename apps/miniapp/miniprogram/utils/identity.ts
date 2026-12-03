import { getApiBaseUrl } from "../config";
import { describeRequestFailure } from "./request-failure";

/**
 * 访客身份（登录）对接。
 *
 * 与 `session.ts` 的分工：
 *   - `session.ts` 管的是「令牌怎么存、怎么带、怎么续」；
 *   - 这里管的是「怎么跟服务端的身份提供者换到令牌」。
 *
 * ## 当前的现实约束
 *
 * 真实的清华身份认证必须由学校托管的登录页完成，小程序要用 `web-view`
 * 把用户送过去。而 `web-view` 只能打开**已在小程序后台登记的业务域名**，
 * 且体验版/正式版强制 HTTPS。也就是说真实 CAS 登录的前提是
 * 「已发布 + 已有域名」，这两点都不在代码层面能解决。
 *
 * 因此这里把两条路径都写清楚：
 *   - 本地开发身份（`completed: true`）：直接拿到会话，可完整联调；
 *   - 真实 CAS（`completed: false`）：返回需要打开的登录地址，
 *     由调用方用 `web-view` 处理；未配置域名时给出明确说明而不是静默失败。
 */

export interface IdentityStatus {
  provider: string;
  configured: boolean;
  missing: string[];
  required: boolean;
  authenticated: boolean;
  message: string;
}

export interface AuthStatus {
  wechatLogin: boolean;
  appIdSuffix: string | null;
  mode: string;
  message: string;
  identity: IdentityStatus;
}

export class IdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IdentityError";
  }
}

interface ErrorPayload {
  error?: { code?: string; message?: string };
}

function request<T>(
  path: string,
  options: {
    method?: "GET" | "POST";
    data?: Record<string, unknown>;
    token?: string;
  } = {}
): Promise<{ statusCode: number; data: T & ErrorPayload }> {
  return new Promise((resolve, reject) => {
    wx.request<T & ErrorPayload>({
      url: `${getApiBaseUrl()}${path}`,
      method: options.method ?? "GET",
      data: options.data,
      timeout: 15000,
      header: {
        "content-type": "application/json",
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {})
      },
      success: (response) => resolve(response),
      fail(error) {
        reject(new IdentityError(describeRequestFailure(error?.errMsg)));
      }
    });
  });
}

/** 查询服务端身份配置与当前会话状态。 */
export async function fetchAuthStatus(token = ""): Promise<AuthStatus> {
  const response = await request<AuthStatus>("/api/auth/status", { token });
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw new IdentityError(
      response.data?.error?.message ?? "无法读取登录状态"
    );
  }
  return response.data;
}

export type IdentityLoginResult =
  | { kind: "session"; token: string; userId: string; expiresAt: string }
  | { kind: "redirect"; loginUrl: string; state: string };

/** 提取登录地址里的查询参数，避免依赖小程序里不存在的 `URL`。 */
function readQueryValue(url: string, key: string): string {
  const query = url.split("?")[1]?.split("#")[0] ?? "";
  for (const pair of query.split("&")) {
    const [name, value = ""] = pair.split("=");
    if (name === key) {
      return decodeURIComponent(value);
    }
  }
  return "";
}

/**
 * 发起身份认证。
 *
 * ## 两条路径
 *
 * 真实 CAS 会返回需要 `web-view` 打开的学校登录页（`redirect`）。
 *
 * 本地开发身份走的是本地回调，小程序无法跟随服务端重定向，
 * 因此这里**替它走完那一步**：用 POST 换回 JSON 令牌。
 * 这样开发阶段就能把「门禁 → 登录 → 拿到会话 → 访问业务接口」
 * 这条链路在真机上完整跑通，而真实 CAS 的代码路径不受影响。
 */
export async function startIdentityLogin(
  returnUrl = "/"
): Promise<IdentityLoginResult> {
  const response = await request<{
    provider: string;
    completed: boolean;
    token?: string;
    userId?: string;
    expiresAt?: string;
    loginUrl?: string;
    state?: string;
  }>("/api/auth/identity/start", { method: "POST", data: { returnUrl } });

  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw new IdentityError(
      response.data?.error?.message ?? "无法发起登录，请稍后重试"
    );
  }

  const body = response.data;
  if (body.completed) {
    if (!body.token || !body.userId) {
      throw new IdentityError("服务端没有返回会话令牌");
    }
    return {
      kind: "session",
      token: body.token,
      userId: body.userId,
      expiresAt: body.expiresAt ?? ""
    };
  }

  if (!body.loginUrl || !body.state) {
    throw new IdentityError("服务端没有给出登录地址");
  }

  // 开发身份的登录地址指向本地回调，直接在这里把它走完。
  if (body.loginUrl.includes("/api/auth/dev/complete")) {
    const ticket = readQueryValue(body.loginUrl, "ticket");
    const complete = await request<{
      token?: string;
      userId?: string;
      expiresAt?: string;
    }>("/api/auth/dev/complete", {
      method: "POST",
      data: { state: body.state, ticket }
    });
    if (complete.statusCode < 200 || complete.statusCode >= 300) {
      throw new IdentityError(
        complete.data?.error?.message ?? "登录没有完成，请重试"
      );
    }
    if (!complete.data.token || !complete.data.userId) {
      throw new IdentityError("服务端没有返回会话令牌");
    }
    return {
      kind: "session",
      token: complete.data.token,
      userId: complete.data.userId,
      expiresAt: complete.data.expiresAt ?? ""
    };
  }

  return { kind: "redirect", loginUrl: body.loginUrl, state: body.state };
}

/**
 * 真实 CAS 登录需要 `web-view`，而 `web-view` 要求域名已登记且为 HTTPS。
 * 本地局域网地址一定不满足，提前判断可以让提示更具体，
 * 而不是让用户对着一个空白页猜原因。
 */
export function describeRedirectBlocker(loginUrl: string): string {
  let host = "";
  try {
    // 小程序里没有 URL 类时用正则兜底。
    const matched = /^https?:\/\/([^/?#]+)/i.exec(loginUrl);
    host = matched?.[1] ?? "";
  } catch {
    host = "";
  }

  if (/^http:\/\//i.test(loginUrl)) {
    return `登录地址 ${host} 使用 HTTP，小程序 web-view 只允许 HTTPS 的业务域名。`;
  }
  return (
    `登录地址 ${host} 需要在微信公众平台登记为业务域名后才能用 web-view 打开。` +
    `当前是校内演示环境（局域网 IP），这一步要等有了正式域名再做。`
  );
}
