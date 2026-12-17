/**
 * 位置能力：选点、取当前定位、算距离。
 *
 * ## 为什么单独一个模块
 *
 * 位置相关的小程序 API 有几个容易踩的点，集中在一处才好统一处理：
 *
 * 1. **授权被拒后 `wx.chooseLocation` 会直接失败，而不是再弹一次授权框。**
 *    用户第一次点了「拒绝」，之后每次调用都静默失败。必须显式引导用户
 *    去 `wx.openSetting` 打开，否则用户会以为「这个功能坏了」。
 * 2. **坐标系是 gcj02。** 这正是 `<map>` 与 `wx.chooseLocation` 用的坐标系，
 *    所以不需要任何转换 —— 反过来，若把 wgs84 的 GPS 坐标直接当 gcj02 用，
 *    地图上会偏移几百米（这就是国内地图必须用 gcj02 的原因）。
 * 3. **失败要给得出人话的原因。** 「定位失败」对用户毫无帮助，
 *    要区分「你拒绝了授权」「手机定位没开」「超时」。
 */
import { ApiError } from "./errors";

export interface PickedLocation {
  latitude: number;
  longitude: number;
  /** 地点名，如「清华大学第六教学楼」。可能为空串。 */
  name: string;
  /** 详细地址。可能为空串。 */
  address: string;
}

/**
 * 把小程序的位置报错翻译成人话。
 *
 * 这些 errMsg 字符串是小程序实际返回的内容，按常见程度排序。
 */
export function describeLocationFailure(errMsg: string | undefined): string {
  const raw = errMsg ?? "";

  if (raw.includes("auth deny") || raw.includes("authorize:fail")) {
    return "需要位置权限才能在地图上标记地点";
  }
  if (raw.includes("openSetting")) {
    return "请在设置里允许使用位置信息";
  }
  if (raw.includes("cancel")) {
    // 用户主动取消不算错误，调用方会单独判断，这里只是兜底文案。
    return "已取消选择地点";
  }
  if (raw.includes("system permission denied") || raw.includes("systemPermission")) {
    return "手机的定位服务没有打开，请在系统设置里开启";
  }
  if (raw.includes("timeout")) {
    return "定位超时，请走到开阔处再试一次";
  }
  if (raw.includes("fail")) {
    return "定位没有成功，请稍后再试";
  }
  return "定位没有成功，请稍后再试";
}

/** 用户主动取消选点时的标记。取消不是错误，界面不该报错。 */
export class LocationCancelledError extends Error {
  constructor() {
    super("已取消选择地点");
    this.name = "LocationCancelledError";
  }
}

function isCancel(raw: string): boolean {
  return raw.includes("cancel");
}

function isAuthDenied(raw: string): boolean {
  return raw.includes("auth deny") || raw.includes("authDeny");
}

/**
 * 确保拿到 `scope.userLocation` 授权。
 *
 * 关键在于「之前拒绝过」这种情况：此时 `wx.authorize` 不会再弹窗，
 * 而是直接失败。必须走 `wx.openSetting` 让用户手动打开。
 * 少了这一步，功能在用户第一次点错之后会**永久失效**且没有提示。
 *
 * 返回 true 表示已授权。
 */
export function ensureLocationPermission(
  purpose = "使用位置服务"
): Promise<boolean> {
  return new Promise((resolve) => {
    wx.getSetting({
      success(setting) {
        const granted = setting.authSetting["scope.userLocation"];
        if (granted === true) {
          resolve(true);
          return;
        }

        if (granted === false) {
          // 之前明确拒绝过：authorize 不会再弹窗，只能引导去设置页。
            wx.showModal({
              title: "需要位置权限",
              content: `${purpose}需要位置权限，去设置里打开吗？`,
              confirmText: "去设置",
              cancelText: "先不",
            success(modal) {
              if (!modal.confirm) {
                resolve(false);
                return;
              }
              wx.openSetting({
                success(openSetting) {
                  resolve(openSetting.authSetting["scope.userLocation"] === true);
                },
                fail() {
                  resolve(false);
                }
              });
            },
            fail() {
              resolve(false);
            }
          });
          return;
        }

        // 从未请求过：正常弹授权框。
        wx.authorize({
          scope: "scope.userLocation",
          success() {
            resolve(true);
          },
          fail() {
            resolve(false);
          }
        });
      },
      fail() {
        // 读设置都失败时不要卡死功能，让后续调用自己报错。
        resolve(false);
      }
    });
  });
}

/**
 * 让用户在地图上选一个点。
 *
 * 用 `wx.chooseLocation` 而不是 `wx.getLocation`，有两个原因：
 *
 * - **`chooseLocation` 返回 `name` 与 `address`**，用户不用再手打一遍地名，
 *   而且这个地名比手打的准确得多；
 * - **`getLocation` 有类目限制**（只对电商、医疗、生活服务等类目开放），
 *   审核环节会拦截；`chooseLocation` 没有这个限制。
 *
 * 例外：`chooseLocation` 只能用于用户主动选择的场景，无法「静默取当前位置」。
 * 所以「看看我附近有什么」这种需要主动定位的场景仍然要用 `getLocation`，
 * 见 `getCurrentLocation`。
 */
export async function pickLocation(): Promise<PickedLocation> {
  const permitted = await ensureLocationPermission("在地图上标记地点");
  if (!permitted) {
    throw new ApiError("需要位置权限才能在地图上标记地点");
  }

  return await new Promise<PickedLocation>((resolve, reject) => {
    wx.chooseLocation({
      success(result) {
        resolve({
          latitude: result.latitude,
          longitude: result.longitude,
          name: result.name ?? "",
          address: result.address ?? ""
        });
      },
      fail(error) {
        const raw = error?.errMsg ?? "";
        if (isCancel(raw)) {
          // 主动取消不是错误。用一个专门的类型与真正的失败区分开，
          // 免得界面弹出「定位失败」吓用户一跳。
          reject(new LocationCancelledError());
          return;
        }
        if (isAuthDenied(raw)) {
          reject(new ApiError("需要位置权限才能在地图上标记地点"));
          return;
        }
        reject(new ApiError(describeLocationFailure(raw)));
      }
    });
  });
}

/**
 * 取当前定位。用于「看看我附近有什么」。
 *
 * 这个接口**有类目限制**，未开通的小程序调用会失败。因此：
 *   - 它必须是**可选增强**，失败时界面要能退回手输地名；
 *   - 不要在进入页面时自动调用 —— 会无缘无故弹授权框，
 *     也会让没开通类目的情况每次都报错。只在用户点「附近」时才调。
 */
export async function getCurrentLocation(
  purpose = "查找附近的失物招领"
): Promise<PickedLocation> {
  const permitted = await ensureLocationPermission(purpose);
  if (!permitted) {
    throw new ApiError(`需要位置权限才能${purpose}`);
  }

  return await readCurrentLocation();
}

function readCurrentLocation(): Promise<PickedLocation> {
  return new Promise<PickedLocation>((resolve, reject) => {
    wx.getLocation({
      // gcj02：与 <map> 和 wx.chooseLocation 同一坐标系。
      // 用 wgs84 会让地图上的标记偏移几百米。
      type: "gcj02",
      success(result) {
        resolve({
          latitude: result.latitude,
          longitude: result.longitude,
          name: "",
          address: ""
        });
      },
      fail(error) {
        reject(new ApiError(describeLocationFailure(error?.errMsg)));
      }
    });
  });
}

/**
 * 只在用户**已经授权**位置时读取当前定位；没授权则安静地返回 null。
 *
 * 地图页一打开就调用它来点亮蓝点，但**不能**顺手弹授权框：用户只是来看
 * 校园地图上的图钉，未必想分享自己的位置。已授权时顺带把蓝点点亮是
 * 低成本增强；未授权时用户仍可点页面上的「显示我的位置」主动授权。
 */
export async function getGrantedCurrentLocation(): Promise<PickedLocation | null> {
  const granted = await new Promise<boolean>((resolve) => {
    wx.getSetting({
      success(setting) {
        resolve(setting.authSetting["scope.userLocation"] === true);
      },
      fail() {
        resolve(false);
      }
    });
  });
  if (!granted) {
    return null;
  }
  try {
    return await readCurrentLocation();
  } catch {
    // 刚授权但系统定位服务没开、或取定位超时，都按「暂时没有定位」处理；
    // 地图仍然能正常显示图钉，用户之后还可以再点「显示我的位置」重试。
    return null;
  }
}

/**
 * 在微信内置地图里打开这个位置，供用户直接导航。
 *
 * `wx.openLocation` 打开的是微信的路线规划页，用户可继续调起腾讯地图/高德等。
 * 它不接受 (0,0) 或空坐标，因此这里先挡一遍，避免把「几内亚湾」当成目的地。
 */
export function openLocationNavigation(target: {
  latitude: number | null | undefined;
  longitude: number | null | undefined;
  name?: string;
  address?: string;
}): boolean {
  if (!isUsableCoordinate(target.latitude, target.longitude)) {
    return false;
  }

  wx.openLocation({
    latitude: target.latitude as number,
    longitude: target.longitude as number,
    name: target.name?.trim() || "目标地点",
    address: target.address?.trim() || "",
    scale: 18,
    fail() {
      wx.showToast({
        title: "导航打开失败，请稍后再试",
        icon: "none",
        duration: 2600
      });
    }
  });
  return true;
}

/**
 * 两点间的球面距离（米）。Haversine 公式。
 *
 * 与服务端 `geo.ts` 的算法一致 —— 但这里仍然自己算一份，因为
 * 「附近」模式下服务端已经返回了 `distanceMeters`，此处主要用于
 * 服务端没返回距离的场景（例如地图标注与用户的相对位置）。
 *
 * 两边公式必须一致，否则同一个距离在卡片和地图上会显示成两个数。
 * 实现照抄服务端以避免这种不一致。
 */
export function distanceMeters(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number }
): number {
  /*
   * 与 apps/api/src/landmarks.ts 的 haversineMeters 保持**完全一致**，
   * 包括这个半径常数。
   *
   * 两个值只差 8.8 米每 1000 公里（0.0014%），看起来无关紧要，
   * 但距离一旦被用来排序就会出现矛盾：服务端按自己的值排好序、
   * 客户端按自己的值显示，边界上可能出现「上面一条 300 米、
   * 下面一条 290 米」。数值一致才不会有这种自相矛盾。
   *
   * test/distance.test.ts 会逐点比对两边的结果。
   */
  const EARTH_RADIUS = 6371008.8;
  const toRad = (deg: number) => (deg * Math.PI) / 180;

  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;

  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * 把距离格式化成界面文案。
 *
 * 刻意不显示「0 米」这种结果：用户看到「0 米」会以为出错了。
 * 小于 50 米统一说「就在附近」。
 */
export function formatDistance(meters: number | null | undefined): string {
  if (meters === null || meters === undefined || !Number.isFinite(meters)) {
    return "";
  }
  if (meters < 50) {
    return "就在附近";
  }
  if (meters < 1000) {
    // 取整到 10 米：定位本身有误差，给出 143 米这种精度是假精确。
    return `约 ${Math.round(meters / 10) * 10} 米`;
  }
  return `约 ${(meters / 1000).toFixed(1)} 公里`;
}

/** 坐标是否可用（与服务端 `isUsableCoordinate` 的判断保持一致）。 */
export function isUsableCoordinate(
  latitude: number | null | undefined,
  longitude: number | null | undefined
): boolean {
  if (typeof latitude !== "number" || typeof longitude !== "number") {
    return false;
  }
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return false;
  }
  // (0,0) 是定位失败的典型返回值，落在几内亚湾。
  if (latitude === 0 && longitude === 0) {
    return false;
  }
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    return false;
  }
  return true;
}

/**
 * 从 `wx.chooseLocation` 的返回值里挑一个适合展示、适合当 `location` 字段的短名。
 *
 * `name` 常常是「清华大学第六教学楼」这种全称，而 `address` 更长。
 * 优先用 `name`；它为空时退回 `address`；都为空才返回空串。
 *
 * 注意：这里只做展示与回填，**不**用来判断坐标是否可信 ——
 * 坐标直接来自选点，就是可信的。
 */
export function preferredPlaceName(location: PickedLocation): string {
  const name = location.name.trim();
  if (name) return name;
  const address = location.address.trim();
  if (address) return address;
  return "";
}
