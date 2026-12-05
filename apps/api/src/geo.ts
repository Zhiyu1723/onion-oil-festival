/**
 * 空间邻近度：让「附近的消息」排到前面。
 *
 * ## 设计原则：邻近是**加成**，不是**筛选**
 *
 * 天真的做法是把距离直接混进总排序分，或者按半径硬筛。两个都有问题：
 *
 * - **混进总分**：会让「隔 50 米但描述完全无关」的东西排到
 *   「隔 800 米但描述完全吻合」的前面。用户要的是「我丢的那个东西」，
 *   不是「我附近随便什么东西」。
 * - **硬筛半径**：用户丢了东西但没人上报，半径内没有结果，页面就空了。
 *   而实际上稍远一点的那条消息可能正是他要的。
 *
 * 所以这里用**乘数**：文字相关性决定基准分，距离只在同一量级内做微调，
 * 且加成上限被压得很低（最多 +25%）。这样「附近」是锦上添花，
 * 不会把相关性排序掀翻。
 *
 * ## 坐标不可靠的情况必须能降级
 *
 * 两点现实：
 *   1. 用户可能没给坐标（只填了地名文本，且地名不在字典里）。
 *   2. 坐标可能是**字典估算值**而不是实测值，误差可达百米。
 *
 * 对第 1 种情况，乘数恒为 1（不奖不罚），排序完全退化成原来的文字匹配。
 * 对第 2 种情况，衰减曲线的「近」区间必须给得足够宽（100 米内都算满分），
 * 否则字典误差会把本该加分的算成不加分。
 */

import { haversineMeters } from "./landmarks.js";

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export interface GeoItem {
  latitude?: number | null;
  longitude?: number | null;
}

/**
 * 坐标是否可用。
 *
 * 必须挡住几种脏数据：
 *   - null / undefined / NaN
 *   - (0, 0) —— 几内亚湾「null island」。定位失败时大量 SDK 会返回这个值，
 *     如果不挡，所有定位失败的条目都会聚到同一个点，距离全变成 0，
 *     排序会被彻底污染。OneTHU 也在 GPS 入口专门加了这个守卫。
 *   - 越界值
 */
export function isUsableCoordinate(item: GeoItem): boolean {
  const { latitude: lat, longitude: lon } = item;
  if (typeof lat !== "number" || typeof lon !== "number") return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (lat === 0 && lon === 0) return false;
  if (lat < -90 || lat > 90) return false;
  if (lon < -180 || lon > 180) return false;
  return true;
}

/** 满分区半径（米）。字典估算坐标的误差大致在这个量级内。 */
export const NEAR_FULL_METERS = 100;
/** 衰减到「无加成」的距离（米）。 */
export const NEAR_ZERO_METERS = 2000;
/** 最近处的最大加成倍率。刻意压低，避免盖过文字相关性。 */
export const NEAR_MAX_BOOST = 1.25;

/**
 * 距离 → 排序乘数。
 *
 * 分段线性：100 米内恒定 1.25，之后线性衰减到 2000 米的 1.0，更远保持 1.0
 * （不惩罚 —— 远不代表无关，只是不再加分）。
 *
 * 为什么用分段线性而不是 exp/高斯衰减：指数衰减在这个尺度上太陡，
 * 200 米就差出很多分，而 200 米恰好是字典坐标误差的量级；
 * 线性衰减对误差更宽容，也更容易向用户解释（「100 米内算同处」）。
 */
export function proximityMultiplier(distanceMeters: number): number {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) return 1;
  if (distanceMeters <= NEAR_FULL_METERS) return NEAR_MAX_BOOST;
  if (distanceMeters >= NEAR_ZERO_METERS) return 1;

  const t =
    (distanceMeters - NEAR_FULL_METERS) / (NEAR_ZERO_METERS - NEAR_FULL_METERS);
  return NEAR_MAX_BOOST - (NEAR_MAX_BOOST - 1) * t;
}

export interface ProximityResult {
  /** 排序乘数，>=1。 */
  multiplier: number;
  /** 距离（米）。任一点坐标不可用时为 null。 */
  distanceMeters: number | null;
}

/**
 * 计算某个条目相对于参照点的邻近加成。
 *
 * 任一方坐标不可用 → 乘数 1、距离 null（优雅降级，排序不受影响）。
 */
export function proximityTo(
  origin: GeoItem,
  item: GeoItem
): ProximityResult {
  if (!isUsableCoordinate(origin) || !isUsableCoordinate(item)) {
    return { multiplier: 1, distanceMeters: null };
  }

  const distanceMeters = haversineMeters(
    origin.latitude as number,
    origin.longitude as number,
    item.latitude as number,
    item.longitude as number
  );

  return { multiplier: proximityMultiplier(distanceMeters), distanceMeters };
}

/**
 * 用**包围盒**先粗筛，避免对全表逐条算 Haversine。
 *
 * 这是空间查询的标准两步法：先用便宜的矩形判断排除绝大多数点，
 * 只对矩形内的点算球面距离。矩形用「1 纬度 ≈ 111km」和
 * 「1 经度 ≈ 111km × cos(纬度)」换算。
 *
 * 为什么值得做：条目少时无所谓，但列表页每次滚动都可能重算；
 * 而包围盒只是一次减法加比较，比三角函数便宜得多。
 *
 * 注意包围盒是**矩形**，比圆大 —— 所以它只用于粗筛，
 * 真正的判定仍然交给 haversine（半径内的点会被精筛掉角上的）。
 */
export function withinBoundingBox(
  origin: GeoPoint,
  item: GeoItem,
  radiusMeters: number
): boolean {
  if (!isUsableCoordinate(origin) || !isUsableCoordinate(item)) return false;

  const lat = item.latitude as number;
  const lon = item.longitude as number;

  const latDelta = radiusMeters / 111_320;
  const cosLat = Math.cos((origin.latitude * Math.PI) / 180);
  // 高纬度处 cos 趋近 0，经度容差会爆掉。这里给一个下限兜底，
  // 避免在北京之外的极端纬度上算出 Infinity。
  const lonDelta = radiusMeters / (111_320 * Math.max(cosLat, 0.01));

  return (
    Math.abs(lat - origin.latitude) <= latDelta &&
    Math.abs(lon - origin.longitude) <= lonDelta
  );
}

/**
 * 按距离筛选并排序「附近的消息」。
 *
 * 与 `proximityTo` 的区别：这是用户主动点「附近」时的**精确**查询，
 * 所以它真的按圆半径筛，且按距离升序返回。
 * 而排序加成的场景（上面的乘数）不筛，只微调顺序。
 */
export function nearbyItems<T extends GeoItem>(
  origin: GeoPoint,
  items: T[],
  radiusMeters = 1000
): Array<{ item: T; distanceMeters: number }> {
  if (!isUsableCoordinate(origin)) return [];

  const result: Array<{ item: T; distanceMeters: number }> = [];

  for (const item of items) {
    // 第一步：便宜的矩形粗筛
    if (!withinBoundingBox(origin, item, radiusMeters)) continue;

    // 第二步：精确球面距离
    const distanceMeters = haversineMeters(
      origin.latitude,
      origin.longitude,
      item.latitude as number,
      item.longitude as number
    );

    if (distanceMeters <= radiusMeters) {
      result.push({ item, distanceMeters });
    }
  }

  return result.sort((a, b) => a.distanceMeters - b.distanceMeters);
}
