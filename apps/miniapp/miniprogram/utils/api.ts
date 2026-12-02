import { getApiBaseUrl } from "../config";
import type {
  CreateItemInput,
  ItemDetail,
  ItemFilters,
  ItemMatchesResponse,
  ItemSearchResponse,
  MyClaim,
  OwnerItem
} from "../types";
import {
  clearSession,
  ensureSession,
  getOrCreateAnonymousId,
  renewSession
} from "./session";

interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
  };
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  data?: WechatMiniprogram.IAnyObject;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly statusCode = 0,
    readonly code = "REQUEST_FAILED"
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ApiHealth {
  /** 实际请求的完整地址，用于在真机上排查连不上的原因。 */
  url: string;
  ok: boolean;
  detail: string;
}

/**
 * 不做登录、不抛异常地探一次 `/api/health`。
 *
 * 这是给真机排查用的：手机上连不上时，用户（和帮忙排查的人）最需要知道的是
 * 「到底请求了哪个地址」。因此这里把完整 URL 一并返回，而不是只说一句
 * 「网络错误」。刻意不复用 `request()`：它要求先登录，而登录本身也要联网，
 * 会在连不上时给出更难定位的错误。
 */
export function checkApiHealth(): Promise<ApiHealth> {
  const url = `${getApiBaseUrl()}/api/health`;

  return new Promise((resolve) => {
    wx.request<{ ok?: boolean }>({
      url,
      method: "GET",
      timeout: 8000,
      success(response) {
        const reachable =
          response.statusCode >= 200 && response.statusCode < 300;
        if (reachable && response.data?.ok === true) {
          resolve({ url, ok: true, detail: "连接正常" });
          return;
        }
        if (reachable) {
          // 有响应，但响应体不对：地址大概率指向了别的服务。
          resolve({
            url,
            ok: false,
            detail: `地址可访问但响应异常（HTTP ${response.statusCode}）`
          });
          return;
        }
        resolve({
          url,
          ok: false,
          detail: `服务端返回 HTTP ${response.statusCode}`
        });
      },
      fail(error) {
        const message = String(error?.errMsg ?? "");
        resolve({
          url,
          ok: false,
          detail: /domain/i.test(message)
            ? "域名未通过校验（预览/体验版可能要求 HTTPS 且域名已在后台配置）"
            : /timeout/i.test(message)
              ? "请求超时，手机可能不在同一网络"
              : "无法连接，请确认服务已启动且手机与电脑同一网络"
        });
      }
    });
  });
}

/** 设备临时身份，登录前的兜底身份与历史数据迁移来源。 */
export function currentUserId(): string {
  return getOrCreateAnonymousId();
}

function sendRequest<T>(
  path: string,
  options: RequestOptions,
  token: string
): Promise<{ statusCode: number; data: T & ApiErrorBody }> {
  // 这里不需要（也无法）为无请求体的请求指定 content-type：wx.request 在
  // 缺省时会自动补上 `content-type: application/json` 并带 `content-length: 0`。
  // 服务端已针对这种「声明了 JSON 但内容为空」的请求做了容错，
  // 否则 DELETE 在真机上会被判成 400（详见 apps/api/src/server.ts 中的解析器）。
  const header: Record<string, string> = {
    authorization: `Bearer ${token}`
  };
  if (options.data !== undefined) {
    header["content-type"] = "application/json";
  }

  return new Promise((resolve, reject) => {
    wx.request<T & ApiErrorBody>({
      url: `${getApiBaseUrl()}${path}`,
      method: options.method ?? "GET",
      data: options.data,
      timeout: 15000,
      header,
      success(response) {
        resolve({
          statusCode: response.statusCode,
          data: response.data as T & ApiErrorBody
        });
      },
      fail(error) {
        reject(
          new ApiError(
            error.errMsg.includes("timeout")
              ? "服务器响应超时，请稍后再试"
              : "无法连接服务器，请检查网络或 API 地址"
          )
        );
      }
    });
  });
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const token = await ensureSession();
  const first = await sendRequest<T>(path, options, token);

  if (first.statusCode >= 200 && first.statusCode < 300) {
    return first.data as T;
  }

  // 会话过期时清掉本地令牌并重试一次，用户无感。
  if (first.statusCode === 401 || first.data?.error?.code === "SESSION_EXPIRED") {
    clearSession();
    const renewed = await renewSession();
    const second = await sendRequest<T>(path, options, renewed);
    if (second.statusCode >= 200 && second.statusCode < 300) {
      return second.data as T;
    }
    throw new ApiError(
      second.data?.error?.message ?? "登录状态已失效，请重新进入小程序",
      second.statusCode,
      second.data?.error?.code
    );
  }

  throw new ApiError(
    first.data?.error?.message ?? "请求没有完成，请稍后再试",
    first.statusCode,
    first.data?.error?.code
  );
}

export function listItems(
  filters: ItemFilters,
  ai = false
): Promise<ItemSearchResponse> {
  const query: string[] = [];
  Object.entries(filters).forEach(([key, value]) => {
    if (value) {
      query.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
    }
  });
  if (ai) {
    query.push("ai=1");
  }

  const suffix = query.length > 0 ? `?${query.join("&")}` : "";
  return request(`/api/items${suffix}`);
}

export function getItem(id: string): Promise<ItemDetail> {
  return request(`/api/items/${encodeURIComponent(id)}`);
}

export function getMatches(id: string): Promise<ItemMatchesResponse> {
  return request(`/api/items/${encodeURIComponent(id)}/matches?ai=1`);
}

export function uploadImage(dataUrl: string): Promise<{ url: string }> {
  return request("/api/uploads", {
    method: "POST",
    data: { dataUrl }
  });
}

export function createItem(input: CreateItemInput): Promise<ItemDetail> {
  return request("/api/items", {
    method: "POST",
    data: input as unknown as WechatMiniprogram.IAnyObject
  });
}

export function createClaim(
  itemId: string,
  description: string,
  contact: string
): Promise<{ id: string; itemId: string; status: string; createdAt: string }> {
  return request(`/api/items/${encodeURIComponent(itemId)}/claims`, {
    method: "POST",
    data: { description, contact }
  });
}

export function getMyItems(): Promise<{ items: OwnerItem[] }> {
  return request("/api/me/items");
}

export function getMyClaims(): Promise<{ claims: MyClaim[] }> {
  return request("/api/me/claims");
}

export function markClaimContacted(claimId: string): Promise<{ ok: true }> {
  return request(`/api/me/claims/${encodeURIComponent(claimId)}/contacted`, {
    method: "POST"
  });
}

export function closeItem(itemId: string): Promise<{ ok: true }> {
  return request(`/api/items/${encodeURIComponent(itemId)}/close`, {
    method: "POST"
  });
}

/** 编辑自己发布的信息。 */
export function updateItem(
  itemId: string,
  input: CreateItemInput
): Promise<ItemDetail> {
  return request(`/api/items/${encodeURIComponent(itemId)}`, {
    method: "PUT",
    data: input as unknown as WechatMiniprogram.IAnyObject
  });
}

/** 删除自己发布的信息，其认领申请与图片会一并清理。 */
export function deleteItem(itemId: string): Promise<{ ok: true }> {
  return request(`/api/items/${encodeURIComponent(itemId)}`, {
    method: "DELETE"
  });
}
