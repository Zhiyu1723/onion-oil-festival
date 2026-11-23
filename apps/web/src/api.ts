import type {
  CreateItemInput,
  ItemDetail,
  ItemFilters,
  ItemMatchesResponse,
  ItemSearchResponse,
  MyClaim,
  OwnerItem
} from "./types";

const SESSION_KEY = "guixun-anonymous-user-id";

function getOrCreateUserId(): string {
  const existing = window.localStorage.getItem(SESSION_KEY);
  if (existing) {
    return existing;
  }

  const id = crypto.randomUUID();
  window.localStorage.setItem(SESSION_KEY, id);
  return id;
}

export const currentUserId = getOrCreateUserId();

interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
  };
}

async function request<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("x-user-id", currentUserId);
  if (init.body) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(path, { ...init, headers });
  if (!response.ok) {
    let message = "请求没有完成，请稍后再试";
    try {
      const body = (await response.json()) as ApiErrorBody;
      message = body.error?.message ?? message;
    } catch {
      // Keep the friendly fallback for non-JSON failures.
    }
    throw new Error(message);
  }

  return (await response.json()) as T;
}

export async function listItems(
  filters: ItemFilters,
  ai = false
): Promise<ItemSearchResponse> {
  const query = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value) {
      query.set(key, value);
    }
  });
  if (ai) {
    query.set("ai", "1");
  }

  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return request(`/api/items${suffix}`);
}

export function getItem(id: string): Promise<ItemDetail> {
  return request(`/api/items/${encodeURIComponent(id)}`);
}

export function getMatches(id: string): Promise<ItemMatchesResponse> {
  return request(
    `/api/items/${encodeURIComponent(id)}/matches?ai=1`
  );
}

export function uploadImage(dataUrl: string): Promise<{ url: string }> {
  return request("/api/uploads", {
    method: "POST",
    body: JSON.stringify({ dataUrl })
  });
}

export function createItem(input: CreateItemInput): Promise<ItemDetail> {
  return request("/api/items", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function createClaim(
  itemId: string,
  description: string,
  contact: string
): Promise<{ id: string; itemId: string; status: string; createdAt: string }> {
  return request(`/api/items/${encodeURIComponent(itemId)}/claims`, {
    method: "POST",
    body: JSON.stringify({ description, contact })
  });
}

export function getMyItems(): Promise<{ items: OwnerItem[] }> {
  return request("/api/me/items");
}

export function getMyClaims(): Promise<{ claims: MyClaim[] }> {
  return request("/api/me/claims");
}

export function markClaimContacted(claimId: string): Promise<{ ok: true }> {
  return request(
    `/api/me/claims/${encodeURIComponent(claimId)}/contacted`,
    { method: "POST" }
  );
}

export function closeItem(itemId: string): Promise<{ ok: true }> {
  return request(`/api/items/${encodeURIComponent(itemId)}/close`, {
    method: "POST"
  });
}
