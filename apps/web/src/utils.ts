import type { ClaimStatus, ItemStatus, ItemType } from "./types";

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

export function typePrompt(type: ItemType): string {
  return type === "lost" ? "我丢了东西" : "我拾到了东西";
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
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(new Date(value));
}

export function formatShortDate(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(new Date(value));
}

export function toDateTimeLocal(date: Date): string {
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60_000)
    .toISOString()
    .slice(0, 16);
}

export async function compressImage(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new Error("请选择图片文件");
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error("原始图片不能超过 10 MB");
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("无法读取这张图片"));
      element.src = objectUrl;
    });

    const maxSide = 1600;
    const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("当前浏览器无法处理图片");
    }
    context.drawImage(image, 0, 0, width, height);
    return canvas.toDataURL("image/jpeg", 0.78);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
