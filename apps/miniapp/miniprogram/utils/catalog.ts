import type { ClaimStatus, ItemStatus, ItemType } from "../types";

export const CATEGORIES = [
  "证件卡包",
  "电子设备",
  "钥匙",
  "书籍资料",
  "衣物",
  "运动用品",
  "其他"
] as const;

export function typeLabel(type: ItemType): string {
  return type === "lost" ? "寻物" : "招领";
}

export function typeGlyph(type: ItemType): string {
  return type === "lost" ? "寻" : "招";
}

export function statusLabel(status: ItemStatus): string {
  const labels: Record<ItemStatus, string> = {
    open: "进行中",
    contacted: "已有联系",
    closed: "已关闭"
  };
  return labels[status];
}

export function claimStatusLabel(status: ClaimStatus): string {
  return status === "contacted" ? "发布者已联系" : "等待发布者处理";
}

export function formatDateTime(value: string): string {
  const date = new Date(value);
  const parts = [
    date.getFullYear(),
    `${date.getMonth() + 1}`.padStart(2, "0"),
    `${date.getDate()}`.padStart(2, "0")
  ];
  const time = [
    `${date.getHours()}`.padStart(2, "0"),
    `${date.getMinutes()}`.padStart(2, "0")
  ];
  return `${parts.join("-")} ${time.join(":")}`;
}

export function formatShortDate(value: string): string {
  const date = new Date(value);
  return `${date.getMonth() + 1}/${date.getDate()} ${`${date.getHours()}`.padStart(
    2,
    "0"
  )}:${`${date.getMinutes()}`.padStart(2, "0")}`;
}

export function todayDateValue(): string {
  const now = new Date();
  return [
    now.getFullYear(),
    `${now.getMonth() + 1}`.padStart(2, "0"),
    `${now.getDate()}`.padStart(2, "0")
  ].join("-");
}

export function currentTimeValue(): string {
  const now = new Date();
  return [
    `${now.getHours()}`.padStart(2, "0"),
    `${now.getMinutes()}`.padStart(2, "0")
  ].join(":");
}

/** 把 ISO 时间转成 `<picker mode="date">` 需要的 `YYYY-MM-DD`（本地时区）。 */
export function dateValueOf(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return todayDateValue();
  }
  return [
    date.getFullYear(),
    `${date.getMonth() + 1}`.padStart(2, "0"),
    `${date.getDate()}`.padStart(2, "0")
  ].join("-");
}

/** 把 ISO 时间转成 `<picker mode="time">` 需要的 `HH:mm`（本地时区）。 */
export function timeValueOf(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return currentTimeValue();
  }
  return [
    `${date.getHours()}`.padStart(2, "0"),
    `${date.getMinutes()}`.padStart(2, "0")
  ].join(":");
}
