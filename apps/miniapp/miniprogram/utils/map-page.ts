/**
 * 地图页的纯逻辑：缩放级别推算、筛选、以及「这一屏能看到什么」的汇总。
 *
 * 抽出来的理由与 `utils/map.ts` 一样：这些判断要么容易写错、要么口径
 * 必须唯一（比如「有几条没有位置」在提示文案和标记数量里必须是同一个数），
 * 而且它们都不依赖 `wx`，可以直接跑测试。
 */
import type { CoordinateSource, ItemSummary } from "../types";
import { isUsableCoordinate } from "./location";

/**
 * `<map>` 的 scale 与「每像素代表多少米」的换算基准。
 *
 * ## 这个常数的可信度，以及为什么仍然用它
 *
 * 微信官方文档只说明 scale 的取值范围是 3~20、越大越详细，**没有**给出
 * 每像素对应多少米的公式。`scale = 16` 时 1 逻辑像素约等于 1 米是社区里
 * 通行的经验说法（等价于 Web 墨卡托在纬度 40° 附近、zoom 17 左右）。
 *
 * 所以这个常数是**近似**的。但它只影响「一屏能装下多大的范围」，
 * 而这个判断本来就需要留余量（见下面的 `FIT_RATIO`）：
 *
 *   - 估小了 → 地图略微偏紧，用户可以自己捏合缩放；
 *   - 估大了 → 整片标记挤在中间一小块，仍然看得见。
 *
 * 换句话说，这个近似值只决定「偏紧还是偏松」，**不会**造成「标记全在
 * 屏幕外」那种失败 —— 那种失败是固定用 `DEFAULT_MAP_SCALE`（17）才会有的：
 * 校园坐标在 40.0001~40.0075、116.3145~116.3288 之间，跨度约 824m × 1219m，
 * 而 17 级一屏只看得到 200m 左右，大部分标记会跑到画面外，
 * 用户看到的地图几乎是空的。
 */
const METERS_PER_PIXEL_AT_SCALE_16 = 1;

/**
 * 视野留白系数。
 *
 * 不取 1.0：标记本身有高度（图钉尖在底部，圆头在上面），最外圈的标记
 * 会有一半露在算出来的范围之外。0.75 让实际视野比坐标范围大一些，
 * 保证边缘的图钉完整可见。
 */
const FIT_RATIO = 0.75;

/** 经纬度每度对应的米数（校园尺度上足够准）。 */
const METERS_PER_LATITUDE_DEGREE = 111_320;

/** `<map>` 允许的缩放范围。 */
export const MIN_MAP_SCALE = 3;
export const MAX_MAP_SCALE = 20;

/**
 * `scale` 级别下每逻辑像素代表多少米。
 *
 * 导出给聚类用：拿不到视野范围时，只能退回「按级别估算格子大小」。
 */
export function metersPerPixel(scale: number): number {
  return METERS_PER_PIXEL_AT_SCALE_16 * Math.pow(2, 16 - scale);
}

/**
 * 算出让所有坐标都能装进视野的缩放级别。
 *
 * 取整后**向下**收一级（`Math.floor`），也就是宁可看得偏大一点，
 * 也不要把边缘的标记挤出屏幕 —— 地图上少一个点是看不出来的，
 * 而看得出来的时候用户只会以为「这条没位置」。
 *
 * 没有任何可用坐标时返回 `DEFAULT_MAP_SCALE`，由调用方决定中心点。
 */
export function fitMapScale(
  points: Array<{ latitude: number; longitude: number }>,
  viewport: { width: number; height: number },
  fallbackScale: number
): number {
  const usable = points.filter((point) =>
    isUsableCoordinate(point.latitude, point.longitude)
  );
  if (usable.length === 0) {
    return fallbackScale;
  }
  // 只有一个点：没有范围可言，用回退级别（否则会算出最大级别，
  // 直接怼到那栋楼上，看不出周围有什么）。
  if (usable.length === 1) {
    return fallbackScale;
  }

  const latitudes = usable.map((point) => point.latitude);
  const longitudes = usable.map((point) => point.longitude);

  const latSpanMeters =
    (Math.max(...latitudes) - Math.min(...latitudes)) *
    METERS_PER_LATITUDE_DEGREE;

  // 经度方向的米数要按纬度收缩：北京（约 40°N）cos 后只有 0.766，
  // 不折算会把东西方向的距离算大 30%。
  const midLatitude = (Math.max(...latitudes) + Math.min(...latitudes)) / 2;
  const lonSpanMeters =
    (Math.max(...longitudes) - Math.min(...longitudes)) *
    METERS_PER_LATITUDE_DEGREE *
    Math.cos((midLatitude * Math.PI) / 180);

  // 两个方向都要装得下，所以取更「吃力」的那个方向所需的级别。
  const neededHeight = latSpanMeters / FIT_RATIO;
  const neededWidth = lonSpanMeters / FIT_RATIO;

  const scaleForHeight =
    16 - Math.log2(Math.max(neededHeight, 1) / viewport.height);
  const scaleForWidth =
    16 - Math.log2(Math.max(neededWidth, 1) / viewport.width);

  const fitted = Math.min(scaleForHeight, scaleForWidth);
  const rounded = Math.floor(fitted);

  return clampScale(rounded);
}

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) {
    return MAX_MAP_SCALE;
  }
  return Math.max(MIN_MAP_SCALE, Math.min(MAX_MAP_SCALE, scale));
}

/** 地图页顶部的类型筛选。 */
export type MapFilter = "all" | "lost" | "found";

/**
 * 按类型筛选，并同时算出「有多少条上不了图」。
 *
 * **必须在筛选之后、上图的条目之外单独数一遍**：用户切到「招领」时，
 * 提示里说的「N 条没有位置」应当只统计招领里没有坐标的那些，
 * 否则他会以为漏了几条。
 */
export function selectMapItems(
  items: ItemSummary[],
  filter: MapFilter
): {
  /** 有坐标、能上图的部分（顺序保持原样）。 */
  mappable: ItemSummary[];
  /** 筛选后**没有**坐标、因此上不了图的数量。 */
  unmappable: number;
  /** 筛选后的总数，用于「共 N 条」。 */
  total: number;
} {
  const filtered =
    filter === "all" ? items : items.filter((item) => item.type === filter);

  const mappable: ItemSummary[] = [];
  let unmappable = 0;

  for (const item of filtered) {
    if (isUsableCoordinate(item.latitude, item.longitude)) {
      mappable.push(item);
    } else {
      unmappable += 1;
    }
  }

  return { mappable, unmappable, total: filtered.length };
}

/**
 * 统计坐标来源的分布，用于图例上的计数。
 *
 * 让用户知道「地图上有多少点是估算出来的」比只给一个图例更有用 ——
 * 如果他看到的大多是估算点，就会明白这张图只能用来判断大致方位。
 */
export function countBySource(items: ItemSummary[]): Record<
  "user" | "estimate",
  number
> {
  let user = 0;
  let estimate = 0;
  for (const item of items) {
    if (!isUsableCoordinate(item.latitude, item.longitude)) {
      continue;
    }
    if (item.coordinateSource === "user") {
      user += 1;
    } else {
      estimate += 1;
    }
  }
  return { user, estimate };
}

/** 图钉形状所对应的说明，与 `pinFor` 的分档保持一致。 */
export function sourceLegend(source: CoordinateSource): string {
  return source === "user" ? "发布者选点" : "地名估算";
}

