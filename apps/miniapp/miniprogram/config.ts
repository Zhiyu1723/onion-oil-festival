import { localApiBaseUrl } from "./config.local";

type MiniProgramEnvironment = "develop" | "trial" | "release";

const API_BASE_URLS: Record<MiniProgramEnvironment, string> = {
  develop: "http://127.0.0.1:3001",
  trial: "https://replace-with-your-api.example.com",
  release: "https://replace-with-your-api.example.com"
};

/**
 * 读取当前运行环境（开发版 / 体验版 / 正式版）。
 * `wx.getAccountInfoSync` 在极早期调用可能不可用，因此做保守兜底。
 */
function currentEnvironment(): MiniProgramEnvironment {
  try {
    const environment = wx.getAccountInfoSync().miniProgram.envVersion;
    if (
      environment === "develop" ||
      environment === "trial" ||
      environment === "release"
    ) {
      return environment;
    }
  } catch {
    // 落到开发版地址，通常是开发者工具尚未完成注入。
  }
  return "develop";
}

/**
 * 解析 API 根地址，优先级从高到低：
 *
 * 1. `config.local.ts` 中的 `localApiBaseUrl`（真机调试时由 `npm run miniapp:lan` 写入）
 * 2. 本地缓存 `api-base-url`（调试期临时切换，无需重新编译）
 * 3. `API_BASE_URLS` 中按环境区分的地址
 *
 * 注意：微信正式版与体验版强制使用 HTTPS，且地址必须在小程序后台配置为
 * request / downloadFile 合法域名。开发版可以在开发者工具中勾选
 * “不校验合法域名”后访问局域网 HTTP 地址。
 */
export function getApiBaseUrl(): string {
  const override = String(localApiBaseUrl).trim();
  if (override) {
    return override.replace(/\/+$/, "");
  }

  try {
    const stored = wx.getStorageSync<string>("api-base-url");
    if (typeof stored === "string" && stored.trim()) {
      return stored.trim().replace(/\/+$/, "");
    }
  } catch {
    // 忽略存储异常，继续使用环境默认值。
  }

  return API_BASE_URLS[currentEnvironment()].replace(/\/+$/, "");
}

/**
 * 当前是否仍在使用占位地址。发布前用它给出明确提示，避免把占位域名带上线。
 */
export function isPlaceholderApiBaseUrl(): boolean {
  return getApiBaseUrl().includes("replace-with-your-api.example.com");
}

export function resolveAssetUrl(value: string | null): string {
  if (!value) {
    return "";
  }
  if (/^https?:\/\//.test(value)) {
    return value;
  }
  return `${getApiBaseUrl()}${value.startsWith("/") ? "" : "/"}${value}`;
}
