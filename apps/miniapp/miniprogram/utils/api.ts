import { getApiBaseUrl, getCloudEnvId, useCloudContainer } from "../config";
import type {
  CreateItemInput,
  ItemDetail,
  ItemFilters,
  ItemMatchesResponse,
  ItemSearchResponse,
  MyClaim,
  OwnerItem,
  NfcAsset,
  NfcAssetInput,
  NfcAssetStatus,
  NfcAssetWithFound,
  NfcConfiguration,
  NfcWritePayload
} from "../types";
import { ApiError } from "./errors";
import {
  clearSession,
  ensureSession,
  getOrCreateAnonymousId,
  renewSession
} from "./session";
import { describeRequestFailure } from "./request-failure";
import { callCloudWithRetry } from "./cloud-ready";
import { prepareImageDataUrl, prepareImageFile } from "./image";

interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
  };
}

/**
 * 云托管服务名，与在控制台创建服务时填的名称一致。
 *
 * `wx.cloud.callContainer` 靠这个头把请求路由到正确的服务，填错会返回
 * 「服务不存在」，而不是任何跟业务有关的报错，所以单独提出来放在显眼处。
 */
export const CLOUD_SERVICE_NAME = "guixun-api";

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  data?: WechatMiniprogram.IAnyObject;
}

// ApiError 已下沉到 utils/errors.ts（location.ts 也要用它，避免循环依赖）。
// 这里重新导出，页面原有的 `import { ApiError } from "utils/api"` 不受影响。
export { ApiError };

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
 *
 * **云托管模式下必须走 `callContainer`**（下面单独一个分支）。这是个真实
 * 踩过的坑：健康检查若固定用 `wx.request`，即使整个业务都走云托管，它仍会
 * 触发「不在以下 request 合法域名列表中」——因为云托管模式压根没有域名，
 * 那个地址永远不会被配进白名单。于是「云托管已经配好、业务也通了」的应用
 * 仍然报域名错误，看起来像是没配好。
 */
export function checkApiHealth(): Promise<ApiHealth> {
  if (useCloudContainer()) {
    // 云托管没有域名可展示，用服务名代替，便于确认路由到了哪个服务。
    const label = `cloud://${getCloudEnvId()}/${CLOUD_SERVICE_NAME}/api/health`;
    // 走就绪闸门：健康检查往往是启动后第一个发出的请求，最容易撞上
    // init 尚未完成（报错是容易误判的 "Cloud API isn't enabled"）。
    return callCloudWithRetry(getCloudEnvId(), (cloud) => {
      return new Promise<ApiHealth>((resolve) => {
        cloud.callContainer({
          config: { env: getCloudEnvId() },
          path: "/api/health",
          method: "GET",
          header: { "X-WX-SERVICE": CLOUD_SERVICE_NAME },
          success(response: ICloud.CallContainerResult) {
            const reachable =
              response.statusCode >= 200 && response.statusCode < 300;
            if (reachable && (response.data as { ok?: boolean })?.ok === true) {
              resolve({ url: label, ok: true, detail: "连接正常（云托管）" });
              return;
            }
            resolve({
              url: label,
              ok: false,
              detail: `服务端返回 HTTP ${response.statusCode}`
            });
          },
          fail(error: WechatMiniprogram.GeneralCallbackResult) {
            resolve({
              url: label,
              ok: false,
              detail: describeRequestFailure(error?.errMsg)
            });
          }
        });
      });
    });
  }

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
        // 与其它请求共用同一套翻译，避免同一个原因在两处给出不同说法。
        resolve({
          url,
          ok: false,
          detail: describeRequestFailure(error?.errMsg)
        });
      }
    });
  });
}

/** 设备临时身份，登录前的兜底身份与历史数据迁移来源。 */
export function currentUserId(): string {
  return getOrCreateAnonymousId();
}

/**
 * 走云托管调用服务。
 *
 * 与原 `wx.request` 相比的差别：
 *
 * - **不需要配置服务器域名**，也不需要 HTTPS 证书；
 * - 云托管会自动在请求头里带上 `X-WX-OPENID`，服务端据此识别用户，
 *   所以不必先 `wx.login`、也没有令牌要带；
 * - 请求体上限 100 KiB、响应体上限 1000 KiB、超时最长 15 秒。
 *   图片因此不走这条通道（见 `uploadPickedImage`，改由小程序直传对象存储）。
 */
function sendCloudRequest<T>(
  path: string,
  options: RequestOptions
): Promise<{ statusCode: number; data: T & ApiErrorBody }> {
  const header: Record<string, string> = {
    // 服务名在云托管控制台创建服务时指定，与 apps/api 的部署名一致。
    "X-WX-SERVICE": CLOUD_SERVICE_NAME
  };
  if (options.data !== undefined) {
    header["content-type"] = "application/json";
  }

  return callCloudWithRetry(getCloudEnvId(), (cloud) => {
    return new Promise((resolve, reject) => {
      // callContainer 没有泛型参数（返回的 data 是 any），所以这里显式标注
      // 回调参数类型并在取出后断言，保持与 HTTP 分支一致的返回形状。
      cloud.callContainer({
        config: { env: getCloudEnvId() },
        path,
        method: options.method ?? "GET",
        data: options.data,
        header,
        success(response: ICloud.CallContainerResult) {
          resolve({
            statusCode: response.statusCode,
            data: response.data as T & ApiErrorBody
          });
        },
        fail(error: WechatMiniprogram.GeneralCallbackResult) {
          reject(new ApiError(describeRequestFailure(error?.errMsg)));
        }
      });
    });
  });
}

function sendRequest<T>(
  path: string,
  options: RequestOptions,
  token: string
): Promise<{ statusCode: number; data: T & ApiErrorBody }> {
  if (useCloudContainer()) {
    return sendCloudRequest<T>(path, options);
  }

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
        reject(new ApiError(describeRequestFailure(error?.errMsg)));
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

/**
 * 「看看我附近有什么」。
 *
 * 传坐标时服务端直接用（最准）；只有地名文本时服务端会做模糊匹配，
 * 把「第六教学楼」这类写法归一成标准校园地点。
 *
 * 两者都给时坐标优先 —— 真实定位比字典里的估算值可信。
 */
export function listNearbyItems(
  filters: ItemFilters,
  origin: { latitude: number; longitude: number } | null,
  nearText = ""
): Promise<ItemSearchResponse> {
  return listItems({
    ...filters,
    lat: origin ? String(origin.latitude) : "",
    lng: origin ? String(origin.longitude) : "",
    near: nearText
  });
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

/**
 * 把本地临时图片文件直传对象存储，返回可长期引用的图片地址。
 *
 * 为什么不让后端中转：`callContainer` 的请求体上限是 **100 KiB**，而一张
 * 压缩后的照片转成 base64 通常有好几百 KiB，走 API 必然失败。云托管对象存储
 * 支持小程序直传（`wx.cloud.uploadFile`），图片完全不经过 API 通道，
 * 既绕开限制，也省掉一次中转。
 *
 * 返回的 `cloud://` 文件 ID 直接可以塞进 `<image src>`，不需要换临时链接。
 */
function uploadImageToCloud(filePath: string): Promise<string> {
  // 路径不能以 `/` 开头；用日期分目录，便于在控制台按时间翻找。
  const extension = /\.(jpg|jpeg|png|webp)$/i.exec(filePath)?.[1] ?? "jpg";
  const cloudPath = `items/${new Date().toISOString().slice(0, 10)}/${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 10)}.${extension.toLowerCase()}`;

  // 走同一套就绪闸门：uploadFile 和 callContainer 都要求 init 已完成，
  // 而 init 是异步的。
  return callCloudWithRetry(getCloudEnvId(), (cloud) => {
    return new Promise<string>((resolve, reject) => {
      cloud.uploadFile({
        cloudPath,
        filePath,
        config: { env: getCloudEnvId() },
        success(result: ICloud.UploadFileResult) {
          if (!result.fileID) {
            reject(new ApiError("图片上传没有返回文件 ID"));
            return;
          }
          resolve(result.fileID);
        },
        fail(error: WechatMiniprogram.GeneralCallbackResult) {
          reject(new ApiError(describeRequestFailure(error?.errMsg)));
        }
      });
    });
  });
}

/**
 * 上传一张已挑选的图片，返回持久化后的图片地址。
 *
 * 两种模式分别对应两种存储：云托管直传对象存储，局域网调试仍走原来的
 * 「读成 base64 → 发给后端存磁盘」。两个分支的返回值同为字符串地址，
 * 页面不需要关心用的是哪条路。
 */
export async function uploadPickedImage(path: string): Promise<string> {
  if (useCloudContainer()) {
    const { filePath, mime } = await prepareImageFile(path);
    // 直传不经过后端，格式校验只能在这里做：识别不出格式就不上传，
    // 免得在对象存储里留下一张打不开的图。
    if (!mime) {
      throw new ApiError("无法识别这张图片的格式，请换一张 JPG、PNG 或 WebP 图片");
    }
    return await uploadImageToCloud(filePath);
  }

  const dataUrl = await prepareImageDataUrl(path);
  const uploaded = await uploadImage(dataUrl);
  return uploaded.url;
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

/* ------------------------- NFC 个人物品与标签 ------------------------- */

export function getNfcAssets(): Promise<{
  assets: NfcAssetWithFound[];
  configuration: NfcConfiguration;
}> {
  return request("/api/me/nfc-assets");
}

export function getNfcAsset(assetId: string): Promise<{ asset: NfcAsset }> {
  return request(`/api/me/nfc-assets/${encodeURIComponent(assetId)}`);
}

export function createNfcAsset(input: NfcAssetInput): Promise<{
  asset: NfcAsset;
  writePayload: NfcWritePayload;
  configuration: NfcConfiguration;
}> {
  return request("/api/nfc-assets", {
    method: "POST",
    data: input as unknown as WechatMiniprogram.IAnyObject
  });
}

export function updateNfcAsset(
  assetId: string,
  input: NfcAssetInput
): Promise<{ asset: NfcAsset }> {
  return request(`/api/me/nfc-assets/${encodeURIComponent(assetId)}`, {
    method: "PUT",
    data: input as unknown as WechatMiniprogram.IAnyObject
  });
}

export function getNfcWritePayload(
  assetId: string,
  refresh = false
): Promise<NfcWritePayload> {
  const suffix = refresh ? "?refresh=1" : "";
  return request(
    `/api/me/nfc-assets/${encodeURIComponent(assetId)}/write-payload${suffix}`,
    { method: "POST" }
  );
}

export function confirmNfcWrite(
  assetId: string,
  token: string
): Promise<{ asset: NfcAsset }> {
  return request(
    `/api/me/nfc-assets/${encodeURIComponent(assetId)}/confirm-write`,
    { method: "POST", data: { token } }
  );
}

export function setNfcAssetStatus(
  assetId: string,
  status: Extract<NfcAssetStatus, "active" | "lost" | "returned">
): Promise<{ asset: NfcAsset }> {
  return request(`/api/me/nfc-assets/${encodeURIComponent(assetId)}/status`, {
    method: "POST",
    data: { status }
  });
}

export function deleteNfcAsset(assetId: string): Promise<{ ok: true }> {
  return request(`/api/me/nfc-assets/${encodeURIComponent(assetId)}`, {
    method: "DELETE"
  });
}

/**
 * 用凭证换回物品信息。
 *
 * 标签里只有凭证，物品名称/类别/描述全在服务端，所以读卡之后必须走这一步。
 * `scheme` 是历史参数：旧标签里写的是链接，服务端会从链接里取出凭证。
 */
export function resolveNfcAsset(query: {
  token?: string;
  scheme?: string;
}): Promise<{ asset: NfcAsset; tagToken: string; tagText: string }> {
  if (query.token) {
    return request(`/api/nfc/resolve?token=${encodeURIComponent(query.token)}`);
  }
  const value = query.scheme ?? "";
  return request(`/api/nfc/resolve?scheme=${encodeURIComponent(value)}`);
}
