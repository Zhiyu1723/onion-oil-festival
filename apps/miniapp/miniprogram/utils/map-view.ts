/**
 * 用户手动调整过的地图视野（拖拽 / 捏合缩放）。
 *
 * ## 这个模块解决什么
 *
 * `<map>` 的 `latitude` / `longitude` / `scale` 是**受控属性**：
 * `data` 里是什么值，组件就照着摆什么位置。而且这种「照摆」不是只在
 * 值变化时才发生 —— **组件每次更新都会重新应用一遍**（改 `markers`、
 * 改任何同页面的数据都会触发）。
 *
 * 我们原来每次 `loadItems()` / `applyFilter()` 都会重新 `setData` 一份
 * 「按标记算出来的视野」，于是用户刚拖到食堂、刚捏合放大看一栋楼，
 * 只要下拉刷新、切换筛选、从详情页返回（`onShow` 会重新加载），
 * 甚至只是点了一个图钉（选中态要重画 `markers`），地图就被
 * **拽回**那个算出来的位置。
 *
 * 症状分两阶段被观察到，值得记下来因为第二阶段的诊断完全不同：
 *
 *   1. 最初报的是「能拖能缩，但一刷新/切筛选就跳回原位」；
 *   2. 只把「锁定后不写 `center`/`scale`」改完之后，变成
 *      「无论怎么移动或缩放，都会挪回一开始的位置」——
 *      因为不再写入 ≠ 不再被应用：组件更新时照样把**旧值**重新贴回去。
 *
 * 第二阶段的症状才是决定性的：说明问题在「受控绑定」本身，
 * 而不在「我们何时写入」。所以最终修法是**冻结绑定**（见下）。
 *
 * ## 修法
 *
 * - `latitude` / `longitude` / `scale` 只在**首次加载**写一次，之后一个
 *   字节都不再改。这样组件再怎么重新应用，贴回去的也是同一个值。
 * - 需要重新定位时（首次加载适配、以及用户按「回到全部」）改用
 *   **命令式**的 `MapContext.includePoints()`：它由我们显式调用，
 *   调用一次生效一次，不受组件更新影响。
 *
 * ## 代价（必须说清楚）
 *
 * 切筛选时地图**不再自动重新适配**，需要用户按「回到全部」。
 * 这是根治「跳回」必须放弃的东西：只要那三个属性还跟着数据走，
 * 就一定会跳。而「不动用户的视野」正是他要的。
 *
 * ## 为什么单独成文件
 *
 * 这里的判断是「用起来顺不顺手」的全部所在，而且不依赖 `wx`，
 * 可以直接跑测试。尺寸换算、视野描述同理。
 */
import { distanceMeters, isUsableCoordinate } from "./location";

export interface ViewPoint {
  latitude: number;
  longitude: number;
}

export type ViewBox = { southwest: ViewPoint; northeast: ViewPoint };

/**
 * 校园范围的两个对角点，用于「点太少时」兜住适配级别。
 *
 * 取自地点字典的坐标量级（约 40.0001~40.0075N、116.3145~116.3288E），
 * 是**真实存在的地理范围**，不是编出来的数字 —— 这样把它交给
 * `includePoints` 时，得到的就是「看整个校园」的视野。
 *
 * 为什么需要它：`includePoints` 只按包围盒适配。如果当前筛选只有
 * **一个**标记，包围盒退化成一个点，适配结果会怼到最大缩放级别上，
 * 用户按「回到全部」反而看到那栋楼贴脸放大 —— 比不按更糟。
 */
export const CAMPUS_SCOPE_CORNERS: readonly ViewPoint[] = [
  { latitude: 40.0001, longitude: 116.3145 },
  { latitude: 40.0075, longitude: 116.3288 }
];

/**
 * 经纬度每度对应的米数。
 *
 * 与 `utils/map-page.ts` 里 `fitMapScale` 用的是同一个常数，口径必须一致：
 * 一处按 111320 折算、另一处按别的折算，会让「自动适配的级别」与
 * 「按级别估算的视野盒」互相矛盾 —— 表现为切筛选后视野跳一下。
 */
const METERS_PER_LATITUDE_DEGREE = 111_320;

/**
 * 按中心点与缩放级别估出一个视野盒。
 *
 * `MapContext.getRegion` 偶发失败时用它兜底，这样那句「这一屏约 N 米」
 * 至少还是**这一次**的量感，而不是永远停在初始值上。
 *
 * 这是估算：换算基准本身是近似值（见 `utils/map-page.ts` 里
 * `METERS_PER_PIXEL_AT_SCALE_16` 的说明）。只用于文案量感与
 * 「视野里有没有图钉」的粗判，不用于任何精度判断。
 */
export function boxFromCenterAndScale(
  center: ViewPoint,
  scale: number,
  viewport: { width: number; height: number }
): ViewBox {
  const perPixel = Math.pow(2, 16 - scale);
  const halfHeightMeters = (viewport.height / 2) * perPixel;
  const halfWidthMeters = (viewport.width / 2) * perPixel;

  const halfLat = halfHeightMeters / METERS_PER_LATITUDE_DEGREE;
  // 经度方向按纬度收缩，理由与 `fitMapScale` 相同：北京约 40°N，
  // 不折算会把东西向范围算大 30%。
  const cosLat = Math.cos((center.latitude * Math.PI) / 180);
  const halfLon = halfWidthMeters / (METERS_PER_LATITUDE_DEGREE * cosLat);

  return {
    southwest: {
      latitude: center.latitude - halfLat,
      longitude: center.longitude - halfLon
    },
    northeast: {
      latitude: center.latitude + halfLat,
      longitude: center.longitude + halfLon
    }
  };
}

/** 视野中心。给「把用户位置移到画面里」之类的场景用。 */
export function viewBoxCenter(box: ViewBox): ViewPoint {
  return {
    latitude: (box.southwest.latitude + box.northeast.latitude) / 2,
    longitude: (box.southwest.longitude + box.northeast.longitude) / 2
  };
}

/** 视野对角线长度（米），用来判断这一屏涵盖多大范围。 */
export function viewBoxSpanMeters(box: ViewBox): number {
  return distanceMeters(box.southwest, box.northeast);
}

/**
 * 把当前视野说成一句人话，替代永远写死的标题。
 *
 * 说「校园地图 · 这一屏约 300 米」而不是给视野起个地名：给视野命名
 * 需要一份「点 → 地名」的字典，而那 66 个地点在服务端、还会被管理员改。
 * 在客户端再存一份必然与线上漂移，到时候用户会看到一个**不存在的地名**。
 * 尺度描述不需要任何字典，且同样能让人知道自己看得有多细。
 */
export function describeView(box: ViewBox): string {
  const span = viewBoxSpanMeters(box);
  if (!Number.isFinite(span) || span <= 0) {
    return "校园地图";
  }
  // 取整到 10 米：说「约 320 米」比「约 317.4 米」更像人在讲话，
  // 而这个数字本来就只是给个量感，不需要精度。
  const rounded = Math.max(10, Math.round(span / 10) * 10);
  return `这一屏约 ${rounded} 米`;
}

/**
 * 判断视野里有没有标记 —— 用来决定要不要提示「这一屏没有东西，要不要回到全部」。
 *
 * 用视野盒而不是中心点距离：中心点判定会把「点在屏幕边缘」误判成
 * 「不在视野里」（或反过来），而用户判断的标准就是「屏幕上有没有」。
 */
export function hasMarkerInView(
  box: ViewBox,
  markers: ViewPoint[]
): boolean {
  const minLat = Math.min(box.southwest.latitude, box.northeast.latitude);
  const maxLat = Math.max(box.southwest.latitude, box.northeast.latitude);
  const minLon = Math.min(box.southwest.longitude, box.northeast.longitude);
  const maxLon = Math.max(box.southwest.longitude, box.northeast.longitude);

  return markers.some(
    (marker) =>
      isUsableCoordinate(marker.latitude, marker.longitude) &&
      marker.latitude >= minLat &&
      marker.latitude <= maxLat &&
      marker.longitude >= minLon &&
      marker.longitude <= maxLon
  );
}

/**
 * 决定「回到全部」要交给 `includePoints` 的坐标列表。
 *
 * ## 为什么不能直接把标记坐标交出去
 *
 * `includePoints` 按包围盒适配视野。包围盒退化成**一个点**时（当前筛选
 * 只有一条、或者几条挤在同一个格子里），适配结果会怼到最大级别上，
 * 用户看到的是一栋楼贴脸放大 —— 按「回到全部」得到这种结果比不按更糟。
 *
 * 所以点太少时补上校园的两个**真实对角点**（`CAMPUS_SCOPE_CORNERS`），
 * 把包围盒撑到「整个校园」，此时「回到全部」才是它字面的意思。
 *
 * 阈值取 2：两个点就已经有范围可言。只有一个点时补。
 *
 * 在这两个极端之间（点够多、但都很集中）不适配到校园范围 —— 那会让
 * 用户为了看清某片密集区而按「回到全部」时反而被拉到全校视野。
 * 交给 `includePoints` 按真实包围盒适配即可，与它的语义一致。
 */
export function fitPointsFor(
  markers: ViewPoint[],
  corners: readonly ViewPoint[] = CAMPUS_SCOPE_CORNERS
): ViewPoint[] {
  const usable = markers.filter((marker) =>
    isUsableCoordinate(marker.latitude, marker.longitude)
  );

  if (usable.length >= 2) {
    return usable;
  }

  /*
   * 0 个和 1 个都走这里：0 个时交出去的只有校园对角点，
   * 结果就是「看整个校园」—— 没有标记可看的时候，
   * 这是唯一合理的落点（总比停在一片空白强）。
   */
  return [...usable, ...corners];
}
