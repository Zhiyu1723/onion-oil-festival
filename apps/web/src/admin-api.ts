import type {
  AdminClaim,
  AdminFilters,
  AdminItemCreateInput,
  AdminItemDetail,
  AdminItemInput,
  AdminItemRow,
  AdminLandmark,
  AdminLandmarkInput,
  AdminStats
} from "./admin-types";

/**
 * 管理口令存在 localStorage。
 *
 * 只在这台电脑的浏览器上使用，且服务端仅监听局域网/本机，
 * 因此不引入更复杂的凭据机制；口令本身由服务端 constant-time 校验。
 */
const TOKEN_KEY = "guixun-admin-token";

export function getAdminToken(): string {
  return window.localStorage.getItem(TOKEN_KEY) ?? "";
}

export function setAdminToken(token: string): void {
  window.localStorage.setItem(TOKEN_KEY, token);
}

export function clearAdminToken(): void {
  window.localStorage.removeItem(TOKEN_KEY);
}

/** 管理接口报错时带上状态码，便于区分「口令错」与「没配置」。 */
export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = "BAD_REQUEST"
  ) {
    super(message);
  }
}

interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
  };
}

async function adminRequest<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  const token = getAdminToken();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (init.body) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(path, { ...init, headers });
  } catch {
    throw new AdminApiError(0, "无法连接服务器，请确认后端服务仍在运行");
  }

  if (!response.ok) {
    let message = "操作没有完成，请稍后再试";
    let code = "BAD_REQUEST";
    try {
      const body = (await response.json()) as ApiErrorBody;
      message = body.error?.message ?? message;
      code = body.error?.code ?? code;
    } catch {
      // 非 JSON 响应保留兜底文案。
    }
    throw new AdminApiError(response.status, message, code);
  }

  return (await response.json()) as T;
}

/** 管理页是否已在服务端启用（无需口令）。 */
export function getAdminStatus(): Promise<{ configured: boolean; message: string }> {
  return adminRequest("/api/admin/status");
}

/** 校验口令是否正确。 */
export async function loginAdmin(token: string): Promise<void> {
  await adminRequest("/api/admin/session", {
    method: "POST",
    body: JSON.stringify({ token })
  });
}

export function getAdminStats(): Promise<AdminStats> {
  return adminRequest("/api/admin/stats");
}

export function listAdminItems(
  filters: AdminFilters
): Promise<{ items: AdminItemRow[]; total: number }> {
  const query = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value) {
      query.set(key, value);
    }
  });
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return adminRequest(`/api/admin/items${suffix}`);
}

export function getAdminItem(id: string): Promise<AdminItemDetail> {
  return adminRequest(`/api/admin/items/${encodeURIComponent(id)}`);
}

export function updateAdminItem(
  id: string,
  input: AdminItemInput
): Promise<AdminItemDetail> {
  return adminRequest(`/api/admin/items/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(input)
  });
}

/**
 * 新建一条发布信息。
 *
 * 与编辑分开一个函数而不是复用 PUT（PUT 需要 id）：新建是 POST 到集合地址，
 * 语义不同，混用会让「新建时 id 从哪来」变成调用方的问题。
 */
export function createAdminItem(
  input: AdminItemCreateInput
): Promise<AdminItemDetail> {
  return adminRequest("/api/admin/items", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function setAdminItemStatus(
  id: string,
  status: AdminItemInput["status"]
): Promise<{ ok: true; status: string }> {
  return adminRequest(`/api/admin/items/${encodeURIComponent(id)}/status`, {
    method: "POST",
    body: JSON.stringify({ status })
  });
}

export function deleteAdminItem(id: string): Promise<{ ok: true }> {
  return adminRequest(`/api/admin/items/${encodeURIComponent(id)}`, {
    method: "DELETE"
  });
}

export function listAdminClaims(): Promise<{ claims: AdminClaim[] }> {
  return adminRequest("/api/admin/claims");
}

export function markAdminClaimContacted(id: string): Promise<{ ok: true }> {
  return adminRequest(
    `/api/admin/claims/${encodeURIComponent(id)}/contacted`,
    { method: "POST" }
  );
}

/* ------------------------------------------------------------------ */
/* 校园地点字典                                                        */
/* ------------------------------------------------------------------ */

export function listAdminLandmarks(): Promise<{ landmarks: AdminLandmark[] }> {
  return adminRequest("/api/admin/landmarks");
}

export function createAdminLandmark(
  input: AdminLandmarkInput
): Promise<{ id: string }> {
  return adminRequest("/api/admin/landmarks", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function updateAdminLandmark(
  id: string,
  input: AdminLandmarkInput
): Promise<{ ok: true }> {
  return adminRequest(`/api/admin/landmarks/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(input)
  });
}

/**
 * 删除一个地点。
 *
 * 服务端做的是**软删除**（写墓碑），所以这里可以放心地把它做成一个
 * 可撤销的操作：删掉的地点不会在下次部署被默认值补回来，而且能恢复。
 */
export function deleteAdminLandmark(id: string): Promise<{ ok: true }> {
  return adminRequest(`/api/admin/landmarks/${encodeURIComponent(id)}`, {
    method: "DELETE"
  });
}

export function restoreAdminLandmark(id: string): Promise<{ ok: true }> {
  return adminRequest(
    `/api/admin/landmarks/${encodeURIComponent(id)}/restore`,
    { method: "POST" }
  );
}

/**
 * CSV 导出地址。
 *
 * 用 `<a download>` 触发下载，无法带自定义请求头，
 * 所以口令通过 query 传递（服务端两种方式都接受）。
 */
export function adminExportUrl(): string {
  return `/api/admin/export.csv?token=${encodeURIComponent(getAdminToken())}`;
}
