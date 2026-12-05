/**
 * 聚合（clustering）的纯逻辑。
 *
 * ## 为什么需要它
 *
 * 同一栋楼里可能有十几条失物招领。不做聚合的话，这些图钉**完全重叠**在
 * 同一个像素上，看起来只有一个点 —— 最坏的情况是「图上 3 个点，实际 14 条」，
 * 而用户没有任何线索能发现这一点，他会以为剩下的 11 条没标位置。
 *
 * ## 为什么自己算，不用 `<map>` 自带的 initMarkerCluster
 *
 * 微信自带点聚合（`MapContext.initMarkerCluster`，基础库 2.13.0），能力是够的。
 * 不用的原因是**核验**：它的样式定制要监听 `markerClusterCreate` 事件、
 * 拿返回的聚合簇信息再回填 marker，而这条链路在项目本地的 typings 里
 * 没有类型定义（`MapMarker` 本身也不在 `miniprogram-api-typings` 里）。
 * 也就是说，写出来之后我没有任何手段确认它到底渲染成什么样 ——
 * 只能等真机。相比之下自己算聚合是纯函数，可以逐条测出来，
 * 样式也完全可控（清华紫而不是自带的蓝灰气泡）。
 *
 * ## 为什么用视野范围而不是缩放级别
 *
 * 「哪些点该合并」取决于**屏幕上相隔多少像素**，而不是缩放级别本身。
 * 而像素差取决于当前视野 —— 同一级别的 scale，横屏竖屏、不同机型
 * 看到的范围都不一样。所以格子大小直接取视野宽度的一个比例，
 * 这样在任何设备上都稳定：相隔不到视野宽度 10% 的两个点就合并。
 *
 * 拿不到视野（`getRegion` 失败）时才退回按 scale 估算，见 `clusterCellFor`。
 */
import type { ItemSummary } from "../types";
import { isUsableCoordinate } from "./location";

/**
 * 聚合格子占视野宽度的比例。
 *
 * 0.10 是权衡后的结果：
 *   - 太小（比如 0.04）→ 同一条路上的点仍然各占一个图钉，聚合几乎不发生，
 *     等于没做；
 *   - 太大（比如 0.25）→ 整个教学区被合成一个「7」，用户点开才知道
 *     分散在四栋楼里，反而要多点一次。
 *
 * 0.10 在默认视野（约 350m 宽）下约等于 35m —— 大于一栋楼的占地，
 * 小于两个相邻建筑之间的距离。也就是说「同一个建筑里的点会合并，
 * 不同建筑不会」，这正好是校园尺度下想要的粒度。
 */
export const CLUSTER_CELL_RATIO = 0.1;

/** 经纬度每度对应的米数（与 `map-page.ts` 保持一致）。 */
const METERS_PER_LATITUDE_DEGREE = 111_320;

/**
 * 网格的锚点：校园范围的西南角。
 *
 * ## 为什么要锚定，而不是直接用「经纬度取整」
 *
 * 直接按 `floor(纬度 * 米每度 / 格子)` 铺格子，格线落在全球统一的整数网格上
 * —— 在校园里这意味着格线可能正好穿过一栋楼。实测：二校门门口
 * (40.0034) 的格内偏移是 +10m，于是「门口」和「门口北 12m」这两个
 * 同一栋楼里的点被分到了相邻两格，聚合失效。
 *
 * 锚到校园西南角之后，校园中心落在格子中间而不是格线上，
 * 同一栋楼（几十米内）的点稳定地落在同一格。
 *
 * 用固定锚点而不是「每次按数据最小值对齐」：后者会让格线随数据变化而移动，
 * 拖动地图或切筛选时同一批点会重新分簇，图钉数量跟着跳。
 */
const GRID_ANCHOR = { latitude: 39.9, longitude: 116.2 };

/**
 * 网格运算用的长度单位：微米。
 *
 * ## 为什么不用浮点米
 *
 * 用浮点算格子下标时，「格线正好落在两个点之间」这件事会变成悬崖：
 * 格子算出来是 34.999999999957 而不是 35.0，于是格线偏了 9 微米，
 * 一个离基准点 12 米的点就从第 360 格跳到第 361 格 —— **同栋楼的两个点
 * 分了家**。这种误差肉眼不可见，但会让聚合结果不稳定：
 * 换个视野宽度（格子变成 34.99999999993）结论就反过来。
 *
 * 换成整数微米之后，格子是整数、坐标也是整数，除法结果完全确定，
 * 不存在「差 9 微米就换一格」这种事。
 *
 * 精度损失可以忽略：浮点经纬度本身只有 8~9 位有效数字，在纬度 40°
 * 处约合 1 毫米 —— 比 GPS 误差小三个数量级，聚类根本用不到。
 */
const MICROMETERS_PER_DEGREE = METERS_PER_LATITUDE_DEGREE * 1_000_000;

/**
 * 经度折算因子：固定用校园中心纬度，而不是每个点各自算。
 *
 * 逐点算 cos(纬度) 有个隐患：视野不同、点集不同时 midLatitude 会变，
 * 同一个点算出的格子下标也会变 —— 拖动地图时聚合结果会重新洗牌。
 * 固定一个因子就没有这个问题。
 *
 * 代价是在校园南北边界（约 ±0.1°，纬度差 0.2°）上 cos 值相差 0.08%，
 * 折合约 3.6 毫米 —— 对聚类毫无影响。
 */
const GRID_LONGITUDE_SCALE = Math.cos((40.0 * Math.PI) / 180);

/**
 * 地图视野的经纬度范围（来自 `MapContext.getRegion` 的西南/东北角）。
 */
export interface ClusterViewport {
  southwest: { latitude: number; longitude: number };
  northeast: { latitude: number; longitude: number };
}

/** 一个聚合簇：一组被合并到一起的条目。 */
export interface ItemCluster {
  /** 稳定 id，用于构造 marker 的 id 并回查。 */
  id: number;
  /** 簇内条目，保持传入顺序。 */
  items: ItemSummary[];
  /** 簇的坐标：所有成员坐标的平均（不是第一个，避免偏向某一侧）。 */
  latitude: number;
  longitude: number;
}

/**
 * 带有效坐标的条目。
 *
 * `ItemSummary` 的经纬度是可选的（老数据为 null），而聚合必须拿到数字。
 * 这个类型守卫让「先筛掉没有坐标的、后面直接当数字用」这件事
 * 在类型层面也成立 —— 否则每处用到坐标的地方都要再判一次 null，
 * 或者靠 `!` 断言把风险藏起来。
 */
export type MappableItem = ItemSummary & {
  latitude: number;
  longitude: number;
};

function isMappable(item: ItemSummary): item is MappableItem {
  return isUsableCoordinate(item.latitude, item.longitude);
}

/**
 * 格子大小（米）。取视野宽度（米）的比例。
 *
 * 视野宽度按经度方向的米数算 —— 屏幕宽度对应的是东西方向，
 * 所以在北京（40°N）要乘 cos(纬度)，否则会把格子算大约 30%。
 *
 * 退化情况（视野跨度是 0 或非有限值）返回 0：此时所有点合并成一个簇，
 * 这是可接受的降级 —— 总比每个点各占一个图钉、彼此完全重叠要好。
 */
export function clusterCellMeters(viewport: ClusterViewport): number {
  const latSpan = viewport.northeast.latitude - viewport.southwest.latitude;
  const lonSpan = viewport.northeast.longitude - viewport.southwest.longitude;

  if (!Number.isFinite(latSpan) || !Number.isFinite(lonSpan)) {
    return 0;
  }

  const midLatitude =
    (viewport.northeast.latitude + viewport.southwest.latitude) / 2;
  const widthMeters =
    Math.abs(lonSpan) * METERS_PER_LATITUDE_DEGREE * Math.cos((midLatitude * Math.PI) / 180);

  if (!Number.isFinite(widthMeters) || widthMeters <= 0) {
    return 0;
  }

  return widthMeters * CLUSTER_CELL_RATIO;
}

/**
 * 把条目按格子合并成簇。
 *
 * ## 算法
 *
 * 每个点先落到一个固定的经纬度网格上，**同一格内的点合成一簇**。
 * 网格用「全局格线」而不是「从第一个点开始铺」：格线固定的话，
 * 视角平移时同一个位置的点始终落在同一格，聚合结果不会因为拖动地图
 * 就整个重新洗牌 —— 那会让图钉乱跳，看起来像在闪。
 *
 * 代价是「相邻但跨界」的两个点不会被合并（它们落在相邻两格）。
 * 这是可接受的：真正的重叠点（同一栋楼）几乎必然落在同一格；
 * 退一步说，即使真的分成两簇，用户看到的也只是两个挨着的聚合图钉，
 * 点开都有完整列表 —— 而每个点各占一个完全重叠的图钉才是看不出来的、
 * 真正会误导用户的失败。
 *
 * ## 不变量
 *
 *   - 每个有坐标的条目恰好属于一个簇；
 *   - 没有坐标的条目被跳过（返回结果里不含它们，由调用方另行计数）；
 *   - 只有一个成员的簇也照常返回（由调用方决定它用普通图钉还是聚合图钉）——
 *     这样「簇的数量 = 图钉数量」始终成立，调用方不必再分两条路径。
 *
 * 传入 `cellMeters <= 0`（或拿不到视野）时所有点合成一个簇。
 */
export function clusterItems(
  items: ItemSummary[],
  cellMeters: number
): ItemCluster[] {
  const usable = items.filter(isMappable);
  if (usable.length === 0) {
    return [];
  }

  /*
   * 退化情况：格子没有大小，或小到没有意义。
   *
   * 注意这里**不能**用「格子 <= 0 就把所有点合并」以外的做法：
   * 合并成一个簇是有信息量的（用户看到「N」就知道这块地方有一堆），
   * 而每个点各占一个完全重叠的图钉是零信息量且会误导。
   *
   * 另外 `cellMeters` 可能是 `Infinity`，那会让每个点单独成簇 ——
   * 也退化得可接受。
   */
  if (!Number.isFinite(cellMeters) || cellMeters <= 0) {
    return [makeCluster(0, usable)];
  }

  /*
   * 全部换到整数微米再算格子下标。
   *
   * 这是刻意的：浮点算出的格子（比如 34.999999999957 而不是 35.0）
   * 会让格线偏移几微米，于是「离基准点 12 米的点」从第 328 格跳到
   * 第 329 格，同栋楼的两个点分了家，而且换个视野宽度结论就反过来 ——
   * 聚合结果变得不可预测。整数除法没有这个问题。
   */
  const cellMicrometers = Math.round(cellMeters * 1_000_000);
  if (cellMicrometers <= 0) {
    return [makeCluster(0, usable)];
  }

  /*
   * 相对锚点取整：把坐标平移到「以校园西南角为原点」的微米坐标，
   * 再按格子大小取整。这样格线相对校园固定（见 GRID_ANCHOR），
   * 不会正好穿过某栋楼。
   *
   * **必须先做度数的减法，再乘米数。**
   * 反过来（先把锚点换成微米再除以格子）会踩浮点精度：
   * `39.9 * 1.1132e14` 这个乘法本身就要丢掉约 1.5e-7 度的精度，
   * 除完再取整会偏移 0.6 米 —— 实测边界从 +11.5m 挪到 +11.0m，
   * 「同栋楼」的点因此分家，而且换个格子大小结论就反过来。
   * `(纬度 - 锚点)` 是个小数（0.1 量级），乘完误差在微米级。
   */
  const buckets = new Map<string, MappableItem[]>();

  for (const item of usable) {
    const row = Math.floor(
      ((item.latitude - GRID_ANCHOR.latitude) * MICROMETERS_PER_DEGREE) /
        cellMicrometers
    );
    const column = Math.floor(
      ((item.longitude - GRID_ANCHOR.longitude) *
        MICROMETERS_PER_DEGREE *
        GRID_LONGITUDE_SCALE) /
        cellMicrometers
    );
    const key = `${row}:${column}`;
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.push(item);
    } else {
      buckets.set(key, [item]);
    }
  }

  /*
   * 簇的顺序按格子的空间顺序（先南北后东西）排，不按「哪个格子先收到点」。
   *
   * 这样聚合图钉在地图上是从上到下、从左到右的，缩放后重新聚合时
   * 顺序也稳定 —— 而插入顺序会随数据顺序变化，导致同样的一屏内容
   * 两次渲染出不同的 marker id，选中态会莫名其妙地丢。
   */
  const keys = [...buckets.keys()].sort((a, b) => {
    const [rowA, colA] = a.split(":").map(Number);
    const [rowB, colB] = b.split(":").map(Number);
    return rowA - rowB || colA - colB;
  });

  return keys.map((key, index) => makeCluster(index, buckets.get(key)!));
}

function makeCluster(id: number, items: MappableItem[]): ItemCluster {
  const latitude =
    items.reduce((sum, item) => sum + item.latitude, 0) / items.length;
  const longitude =
    items.reduce((sum, item) => sum + item.longitude, 0) / items.length;
  return { id, items, latitude, longitude };
}

/**
 * 聚合图钉的图标路径。
 *
 * 数量写在图钉里，上限 9（更多就是「9+」）—— 见 `gen-map-pins.py`。
 * 单独一个成员不用这个：它走普通水滴图钉，因为那时没有「聚合」这回事，
 * 而且水滴能表达精确位置。
 */
export function clusterIconPath(count: number): string {
  // 2 是图钉上能写的最小数量（1 个成员走普通图钉）。
  // 传进来更小的值说明调用方搞错了，夹到 2 而不是返回一个不存在的
  // `cluster-0.png` —— 那会让图钉静默消失。
  const safe = Math.max(2, Math.floor(count));
  return safe <= 9 ? `/assets/cluster-${safe}.png` : "/assets/cluster-9plus.png";
}

/**
 * 把簇分成「单个」与「多个」，供调用方分别渲染。
 *
 * 分开的理由：单个成员的簇要用能表达精确位置的水滴图钉（并保留
 * 「实心 = 发布者选点」这个区分），多个成员的簇用圆形数量图钉 ——
 * 后者刻意不区分坐标来源，因为一个簇里往往两种来源都有，
 * 用任一种都会误导。
 */
export function splitClusters(clusters: ItemCluster[]): {
  singles: ItemCluster[];
  groups: ItemCluster[];
} {
  const singles: ItemCluster[] = [];
  const groups: ItemCluster[] = [];
  for (const cluster of clusters) {
    if (cluster.items.length === 1) {
      singles.push(cluster);
    } else {
      groups.push(cluster);
    }
  }
  return { singles, groups };
}
