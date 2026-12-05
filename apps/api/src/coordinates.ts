/**
 * 坐标校验与来源标注。
 *
 * 从 server.ts 抽出来，有两个原因：
 *   1. **可测试**：坐标有三条进入数据库的路径（发布、用户编辑、管理页编辑），
 *      每条都要过同一套校验。抽成纯函数后可以逐条钉死边界，而不必启动服务。
 *   2. **单一来源**：这三条路径若各写一份校验，迟早会有一条漏掉。
 *
 * ## 为什么校验这么严
 *
 * 坏坐标进库**不会报任何错**，只会让「附近」的结果悄悄错掉 ——
 * 属于最难发现的一类 bug。所以宁可多校验，代价只是偶尔多一次报错。
 */

/**
 * 坐标来源。决定前端能不能说「就在你附近」。
 *
 * - `user`：用户在地图上亲手选的点，或真实定位，准确；
 * - `dictionary`：根据地名文本从校园地点字典里查出的估算值，误差可达百米；
 * - `unknown`：有坐标但来源不明（该列为 NULL 的老数据）；
 * - `none`：没有坐标。
 */
export type CoordinateSource = "user" | "dictionary" | "none" | "unknown";


export interface Coordinates {
  latitude: number;
  longitude: number;
}

/**
 * 清华园及周边的坐标包围盒（gcj02）。
 *
 * 真实校园大约在 纬度 39.98~40.02、经度 116.30~116.36，
 * 这里放宽到约 ±0.1 度（约 11 公里），覆盖五道口、圆明园一带 ——
 * 用户可能在校园边界的路上丢东西。
 *
 * 放宽而不是收紧是刻意的：把边界收紧会让边界上的合法上报被拒，
 * 而用户无法理解「为什么我的位置不被接受」。而放宽到 11 公里，
 * 仍能挡住「经纬度写反」「定位到别的城市」这类真正的错误 ——
 * 这才是要拦的东西。
 */
export const CAMPUS_BOUNDS = {
  minLatitude: 39.9,
  maxLatitude: 40.1,
  minLongitude: 116.2,
  maxLongitude: 116.5
} as const;

export class CoordinateError extends Error {}

/**
 * 解析可选坐标。
 *
 * 三种结果，区别很重要：
 *   - 两个都没给 → 返回 null：用户没标位置，**完全合法**
 *   - 只给一个 → 报错：半对坐标没有意义
 *   - 给了但超出范围/非数值 → 报错
 *
 * 「返回 null」与「报错」必须分开：前者是正常状态，后者是 bug。
 * 如果把「只给一个」也返回 null，用户会以为位置标上了，
 * 而实际没有 —— 等到发现「附近」搜不到东西时已经很难追查了。
 */
export function parseCoordinates(
  latitude: unknown,
  longitude: unknown
): Coordinates | null {
  const hasLat = latitude !== undefined && latitude !== null && latitude !== "";
  const hasLon =
    longitude !== undefined && longitude !== null && longitude !== "";

  if (!hasLat && !hasLon) return null;

  if (!hasLat || !hasLon) {
    throw new CoordinateError("位置坐标不完整，请重新在地图上选点");
  }

  /**
   * 只接受数字或字符串，**显式拒绝对象与数组**。
   *
   * 这里不能偷懒直接 `Number(value)`：`Number([40.0034])` 的结果是
   * `40.0034`（单元素数组会被转成它的元素），于是一个数组能悄悄通过校验。
   * 虽然目前的调用方不会传数组，但这条路径迟早会接上别的数据源
   * （比如解析前端 JSON 的某个中间层），到那时就是静默的错误坐标。
   *
   * 白名单写法（只接受 enum 出的类型）比黑名单更稳：
   * 新增的类型默认被拒，而不是默认被放行。
   */
  const coerce = (value: unknown): number => {
    if (typeof value === "number") return value;
    if (typeof value === "string") return Number(value);
    return Number.NaN;
  };

  const lat = coerce(latitude);
  const lon = coerce(longitude);

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new CoordinateError("位置坐标格式不正确");
  }

  // (0,0) 是定位失败的典型返回值，落在几内亚湾，必须单独点名 ——
  // 否则用户只会看到「超出校园范围」，不知道是定位没成功。
  if (lat === 0 && lon === 0) {
    throw new CoordinateError("定位失败，请重新在地图上选点");
  }

  if (lat < CAMPUS_BOUNDS.minLatitude || lat > CAMPUS_BOUNDS.maxLatitude) {
    throw new CoordinateError("位置超出校园范围，请重新在地图上选点");
  }
  if (lon < CAMPUS_BOUNDS.minLongitude || lon > CAMPUS_BOUNDS.maxLongitude) {
    throw new CoordinateError("位置超出校园范围，请重新在地图上选点");
  }

  return { latitude: lat, longitude: lon };
}

/**
 * 坐标可用性判断。
 *
 * 与 geo.ts 里的 `isUsableCoordinate` 不同：那个是**读数据时**的宽容判断
 * （历史数据可能没坐标，不该因此报错），这个是**写数据时**的严格校验。
 * 两者的严格程度不同是刻意的，所以没有合一。
 */
export function hasCoordinates(
  item: { latitude?: number | null; longitude?: number | null }
): boolean {
  const { latitude: lat, longitude: lon } = item;
  if (typeof lat !== "number" || typeof lon !== "number") return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (lat === 0 && lon === 0) return false;
  return true;
}

/**
 * 标注坐标来源。
 *
 * 前端据此决定文案：只有 `user` 才敢说「就在你附近」。
 * `dictionary` 是根据地名文本估算出来的，误差可达百米 ——
 * 拿它说「就在你附近」会误导用户跑错地方。
 *
 * ## 为什么没有坐标来源时返回 `unknown` 而不是猜一个
 *
 * 之前的写法是 `hasCoordinates(item) ? "user" : "none"`，等于把所有
 * 已有坐标都当成用户亲手选的。这在当时不算错（那时只有一条写入路径），
 * 但它把「不知道」伪装成了「确定」，于是详情页对字典估算出来的位置
 * 也照说「发布者在地图上标出的位置」——**对用户断言了一件我们并不知道的事**。
 *
 * 现在有一列 `coordinate_source` 如实记录来源；老数据（该列为 NULL）
 * 返回 `unknown`，界面必须按「不敢断言」来措辞。
 * 不知道就说不知道，比猜一个看起来更确定的答案安全。
 */
export function coordinateSourceOf(item: {
  latitude?: number | null;
  longitude?: number | null;
  coordinateSource?: CoordinateSource | null;
}): CoordinateSource {
  if (!hasCoordinates(item)) return "none";
  // 白名单校验：库里存的是 VARCHAR，脏数据（拼错、大小写不一致、
  // 迁移时塞了别的值）不该被当成合法来源透传给界面。
  if (item.coordinateSource === "user" || item.coordinateSource === "dictionary") {
    return item.coordinateSource;
  }
  return "unknown";
}
