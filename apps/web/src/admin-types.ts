import type { ItemStatus, ItemType } from "./types";

/** 管理页概览统计。 */
export interface AdminStats {
  items: {
    total: number;
    open: number;
    contacted: number;
    closed: number;
    lost: number;
    found: number;
  };
  claims: {
    total: number;
    pending: number;
  };
  users: number;
  images: number;
  latestCreatedAt: string | null;
}

/** 管理页列表里的一行（比公开列表多了图片数与发布者联系方式）。 */
export interface AdminItemRow {
  id: string;
  type: ItemType;
  title: string;
  category: string;
  location: string;
  occurredAt: string;
  status: ItemStatus;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  ownerContact: string;
  coverImage: string | null;
  imageCount: number;
  claimCount: number;
}

/** 管理页看到的认领申请（含联系方式）。 */
export interface AdminClaim {
  id: string;
  description: string;
  contact: string;
  status: "pending" | "contacted";
  createdAt: string;
  itemId?: string;
  itemTitle?: string;
  itemType?: ItemType;
}

export interface AdminItemDetail extends AdminItemRow {
  description: string;
  isOwner: boolean;
  images: string[];
  claims: AdminClaim[];
}

export interface AdminFilters {
  q: string;
  type: "" | ItemType;
  status: "" | ItemStatus;
}

/** 管理页编辑提交的内容。 */
export interface AdminItemInput {
  type: ItemType;
  title: string;
  category: string;
  location: string;
  occurredAt: string;
  description: string;
  contactOwner: string;
  status: ItemStatus;
}

/**
 * 管理页新建提交的内容。
 *
 * 比编辑少了 `status`：新建的条目一律从「寻找中」开始 —— 运营造一条
 * 数据时先说它「已关闭」没有意义，那种状态只能靠后续操作进入。
 */
export type AdminItemCreateInput = Omit<AdminItemInput, "status">;
