import { cloudEnvId, localApiBaseUrl } from "./config.local";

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
 * 云托管环境 ID。填写后小程序走 `wx.cloud.callContainer`，不再用域名访问 API。
 *
 * 两种模式的区别（选哪种由 `config.local.ts` 里的 `cloudEnvId` 决定）：
 *
 * | | 云托管模式 | 域名模式 |
 * |---|---|---|
 * | 请求方式 | `wx.cloud.callContainer` | `wx.request` |
 * | 服务器域名配置 | **不需要** | 必须在小程序后台配置 |
 * | HTTPS 证书 | 不需要自备 | 必须 |
 * | 登录 | 服务端从 `X-WX-OPENID` 头直接拿 openid | `wx.login` 换 code，服务端再换 openid |
 * | 图片上传 | 小程序直传对象存储 | 发给后端再存本地磁盘 |
 *
 * 域名模式保留给局域网真机调试（见 `npm run miniapp:lan`）用，因为本机没有
 * 云托管环境。两者可以并存，改一个常量就能切换。
 */
export function getCloudEnvId(): string {
  return String(cloudEnvId).trim();
}

/** 是否走云托管。 */
export function useCloudContainer(): boolean {
  return getCloudEnvId().length > 0;
}

/**
 * 解析 HTTP 模式的 API 根地址，优先级从高到低：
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
 *
 * 云托管模式没有域名这个概念，所以不算占位。
 */
export function isPlaceholderApiBaseUrl(): boolean {
  // 云托管模式没有域名，也就没有占位域名的问题。
  if (useCloudContainer()) {
    return false;
  }
  return getApiBaseUrl().includes("replace-with-your-api.example.com");
}

/**
 * 把服务端返回的图片地址转成 `<image>` 能直接用的形式。
 *
 * - `cloud://` 文件 ID：原样返回。小程序原生支持云文件 ID，不需要换临时链接，
 *   这也是云托管模式下图片能正常显示的原因。
 * - `http(s)://`：原样返回（对象存储的 CDN 地址等）。
 * - `/uploads/...`：域名模式下的本地磁盘相对路径，拼上 API 根地址。
 */
export function resolveAssetUrl(value: string | null): string {
  if (!value) {
    return "";
  }
  if (/^(https?:|cloud:)\/\//.test(value)) {
    return value;
  }
  return `${getApiBaseUrl()}${value.startsWith("/") ? "" : "/"}${value}`;
}
