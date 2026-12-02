export type ItemType = "lost" | "found";
export type ItemStatus = "open" | "contacted" | "closed";
export type ClaimStatus = "pending" | "contacted";
export type MatchMode = "recent" | "fuzzy" | "ai";

export interface AiMatchMetadata {
  configured: boolean;
  requested: boolean;
  used: boolean;
  model: string | null;
  message: string | null;
}

export interface ItemSummary {
  id: string;
  type: ItemType;
  title: string;
  category: string;
  location: string;
  occurredAt: string;
  description: string;
  status: ItemStatus;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  coverImage: string | null;
  claimCount: number;
  isOwner: boolean;
  relevanceScore?: number;
  matchReason?: string;
}

export interface ItemDetail extends ItemSummary {
  images: string[];
  /** 仅当请求者是发布者时返回，用于编辑页回填联系方式。 */
  ownerContact: string | null;
}

export interface Claim {
  id: string;
  description: string;
  contact: string;
  status: ClaimStatus;
  createdAt: string;
  updatedAt: string;
}

export interface OwnerItem extends ItemSummary {
  claims: Claim[];
}

export interface MyClaim {
  id: string;
  itemId: string;
  description: string;
  status: ClaimStatus;
  createdAt: string;
  itemType: ItemType;
  itemTitle: string;
  itemLocation: string;
  itemStatus: ItemStatus;
}

export interface ItemFilters {
  q: string;
  type: "" | ItemType;
  category: string;
  location: string;
  from: string;
  to: string;
}

export interface CreateItemInput {
  type: ItemType;
  title: string;
  category: string;
  location: string;
  occurredAt: string;
  description: string;
  contactOwner: string;
  imageUrls: string[];
}

export interface ItemSearchResponse {
  items: ItemSummary[];
  total: number;
  matchMode: MatchMode;
  ai: AiMatchMetadata;
}

export interface ItemMatchesResponse {
  items: ItemSummary[];
  total: number;
  matchMode: Exclude<MatchMode, "recent">;
  ai: AiMatchMetadata;
}

/** `POST /api/auth/login` 的响应。 */
export interface AuthLoginResponse {
  token: string;
  userId: string;
  expiresAt: string;
  /** `wechat` 表示真实 openid 登录，`development` 表示服务端未配置密钥时的本地会话。 */
  mode: "wechat" | "development";
}

/** `GET /api/auth/status` 的响应。 */
export interface AuthStatusResponse {
  wechatLogin: boolean;
  appIdSuffix: string | null;
  mode: "wechat" | "development";
  message: string;
}
