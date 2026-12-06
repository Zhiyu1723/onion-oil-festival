/**
 * 用户手动调整过的地图视野（拖拽 / 捏合缩放）。
 *
 * ## 这个模块解决什么
 *
 * `<map>` 的 `latitude` / `longitude` / `scale` 是**受控属性**：
 * `data` 里是什么值，组件就照着摆什么位置。而我们每次
 * `loadItems()` / `applyFilter()` 都会重新 `setData` 一份「按标记算出来的
 * 视野」——于是用户刚拖到食堂、刚捏合放大看一栋楼，只要下拉刷新、
 * 切换筛选、或者从详情页返回（`onShow` 会重新加载），地图就被
 * **拽回**那个算出来的位置。
 *
 * 症状是「能拖能缩，但一动数据就跳回原位」。用户会觉得这个地图
 * 根本不能自由看 —— 而实际上手势一直是通的，是我们在覆盖他的视野。
 *
 * ## 修法
 *
 * 把「视野归谁管」变成显式的：
 *
 *   - 用户没动过 → 视野归**页面**，数据变化时自动重新适配（这是有用的：
 *     切到「招领」时应该看到招领的点）；
 *   - 用户动过之后 → 视野归**用户**，数据怎么变都不再动它，
 *     直到他自己按「回到全部」。
 *
 * 不这么做的话，两种做法都有硬伤：一直自动适配 = 现在这个毛病；
 * 一直不复位 = 切换筛选后地图停在没点的区域，用户以为数据没了。
 *
 * ## 为什么单独成文件
 *
 * 这里的判断只有一条规则，但它是「用起来顺不顺手」的全部所在，
 * 而且不依赖 `wx`，可以直接跑测试。尺寸换算、视野描述同理。
 */
import { distanceMeters, isUsableCoordinate } from "./location";

export interface ViewPoint {
  latitude: number;
  longitude: number;
}

export type ViewBox = { southwest: ViewPoint; northeast: ViewPoint };

/**
 * 数据变化后，是否应该把视野重新适配到标记上。
 *
 * 用户动过视野之前：应该（保证切筛选后能看到新的点）。
 * 用户动过之后：不应该（那正是「跳回原位」的来源）。
 *
 * 这是整个修复的**唯一一条规则**，所以单独一个函数而不是内联在页面里：
 * 页面里那张判断表（`drag` / `scale` / `update` / `begin` 各怎么处理）
 * 很容易越写越松，而这条规则的松紧直接决定「地图会不会自己跳」。
 */
export function shouldAutoRefit(locked: boolean): boolean {
  return !locked;
}

/**
 * 是否应该把地图定位到「按标记算出来的位置」。
 *
 * 比 `shouldAutoRefit` 多一条：**还没有任何视野记录时也要定位**。
 *
 * 为什么需要这第二种情况：地图可以是收起的（首页那个地图面板默认收起），
 * 而数据在收起期间照样会变（改筛选、下拉刷新）。如果只按「用户动过没有」
 * 判断，用户在展开地图**之前**改过筛选，就会跳过定位 —— 等他展开时，
 * `center` 还是初始的校园中心，而他看到的是与筛选无关的一片地方。
 *
 * 换句话说：`shouldAutoRefit` 管的是「别覆盖用户的视野」，
 * 这里多管一条「也别让他第一眼看错地方」。
 */
export function shouldSetInitialView(
  locked: boolean,
  hasView: boolean
): boolean {
  return !locked || !hasView;
}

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
