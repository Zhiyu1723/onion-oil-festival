/**
 * 地图页：把「已标位置」的条目全部摊在校园地图上。
 *
 * ## 为什么需要一个独立页面
 *
 * 首页那个地图面板的入口藏在「附近」模式的提示行里 —— 要先点某个地点、
 * 等服务端返回附近结果，才会冒出「在地图上看」。也就是说，**打开小程序
 * 根本看不到地图**。地图是这次需求的核心可视化，不该藏在两层筛选之后。
 *
 * 这一页不去动首页那套「按距离筛选」的逻辑：首页回答「我附近有什么」，
 * 这一页回答「东西都丢在哪儿」。两个问题的答案不一样，硬合成一个界面
 * 只会两边都别扭。
 *
 * ## 聚合
 *
 * 同一栋楼里可能有十几条，不做聚合的话这些图钉完全重叠，看起来只有一个 ——
 * 而用户没有任何线索能发现这一点。聚合的纯逻辑在 `utils/map-cluster.ts`，
 * 这里只管「什么时候重算」和「点开之后显示什么」。
 *
 * 重算的时机是**缩放结束**（`bindregionchange` 的 `type === "end"` 且
 * `causedBy === "scale"`）：格子大小按视野宽度算，所以缩放必须重算；
 * 纯拖动不重算 —— 拖动不改变「哪些点离得近」，重算只会让图钉乱跳。
 *
 * ## 视野归谁管
 *
 * `latitude` / `longitude` / `scale` 是**受控属性**，而且组件**每次更新都会
 * 重新应用一遍**（改 `markers`、改这一页任何数据都会触发）。所以只要这三个
 * 属性还跟着数据走，无论我怎么算、什么时候算，用户拖到哪里都会被贴回旧值 ——
 * 这是「无论怎么移动都挪回原位」的真正原因，详见 `utils/map-view.ts` 的说明。
 *
 * 因此这里的规则是：
 *
 *   - 这三个属性**只在首次加载写一次**，之后一个字节都不再改；
 *   - 需要重新定位时（首次适配、以及用户按「回到全部」）用命令式的
 *     `MapContext.includePoints()`。
 *
 * 代价：切筛选时地图不再自动重新适配，要用户按「回到全部」。
 */
import { listItems } from "../../utils/api";
import { describeRequestFailure } from "../../utils/request-failure";
import {
  distanceMeters,
  formatDistance,
  getCurrentLocation,
  getGrantedCurrentLocation,
  openLocationNavigation,
  isUsableCoordinate
} from "../../utils/location";
import {
  boxFromCenterAndScale,
  describeView,
  fitPointsFor,
  hasMarkerInView,
  type ViewBox
} from "../../utils/map-view";
import {
  CAMPUS_CENTER,
  buildGroupMarkers,
  buildSingleMarkers,
  decodeMarkerId,
  type MapMarker
} from "../../utils/map";
import {
  countBySource,
  fitMapScale,
  metersPerPixel,
  selectMapItems,
  type MapFilter
} from "../../utils/map-page";
import {
  CLUSTER_CELL_RATIO,
  clusterCellMeters,
  clusterItems,
  type ClusterViewport,
  type ItemCluster
} from "../../utils/map-cluster";
import type { ItemFilters, ItemSummary } from "../../types";

/** 不带任何筛选的查询条件。 */
const NO_FILTERS: ItemFilters = {
  q: "",
  type: "",
  category: "",
  location: "",
  from: "",
  to: "",
  lat: "",
  lng: "",
  near: ""
};

/** 地图可视区尺寸（px，逻辑像素）。用于推算缩放级别。 */
const VIEWPORT = { width: 375, height: 420 };

/**
 * 校园全图的缩放级别。
 *
 * 不是 `DEFAULT_MAP_SCALE`（17）—— 17 级一屏只看得到 200m 左右，
 * 而校园坐标跨度约 824m × 1219m，用 17 会把大部分标记推到画面外，
 * 地图看起来几乎是空的。14 级大约能看到 1500m × 1600m，正好装下清华园。
 */
const CAMPUS_MAP_SCALE = 14;

/**
 * 拿不到视野时的兜底格子大小（米）。
 *
 * `MapContext.getRegion`（基础库 1.4.0）失败时用它。按 scale 14 估算：
 * 每像素约 4 米 × 视野宽 375 像素 × 比例 0.1 ≈ 150 米。
 *
 * 宁可偏大：格子偏大只是多聚合几个点（点开仍有完整列表），
 * 偏小会让图钉重新重叠 —— 那正是这个功能要解决的问题。
 */
const FALLBACK_CELL_METERS =
  375 * metersPerPixel(CAMPUS_MAP_SCALE) * 0.1;

/** 点选标记后底部卡片里的条目视图。 */
interface SheetRow {
  id: string;
  title: string;
  location: string;
  typeLabel: string;
  glyph: string;
  typeClass: string;
  /** 相对当前中心的距离；没有中心点时为「」。 */
  distanceLabel: string;
  /** 「发布者选点」或「地名估算」—— 让人知道这个点准不准。 */
  sourceLabel: string;
  sourceClass: string;
  /** 这个位置能不能用于导航（坐标是否可用）。 */
  canNavigate: boolean;
}

/** 底部卡片：单条详情，或聚合簇的列表。 */
interface SheetView {
  kind: "single" | "group";
  /** 单条时的标题；聚合时是「这里有 N 条」。 */
  heading: string;
  /** 聚合时的分组标题文案。 */
  subtitle: string;
  rows: SheetRow[];
}

Page({
  data: {
    loading: true,
    error: "",
    /**
     * 「状态栏 + 自定义导航栏」的高度（rpx），由 measureNavSpace 按真机算。
     * 顶部浮层用它让位；兜底 100 是「状态栏 20px + 导航栏 44px」在
     * 常规屏（750/375）上的换算结果。
     */
    navSpace: 100,
    items: [] as ItemSummary[],
    filter: "all" as MapFilter,

    markers: [] as MapMarker[],
    /** 选中的聚合簇在 groups 里的下标；-1 表示没选。 */
    selectedGroup: -1,
    /** 选中的单个条目在 singles 里的下标；-1 表示没选。 */
    selectedSingle: -1,
    sheet: null as SheetView | null,

    center: {
      latitude: CAMPUS_CENTER.latitude as number,
      longitude: CAMPUS_CENTER.longitude as number
    },
    scale: CAMPUS_MAP_SCALE,

    /** 筛选后的总数、能上图的数量、上不了图的数量。 */
    total: 0,
    mappedCount: 0,
    unmappedCount: 0,
    /** 坐标来源分布，给图例用。 */
    userCount: 0,
    estimateCount: 0,
    /** 聚合之后地图上剩下几个点，用来验证聚合是否生效。 */
    pinCount: 0,
    groupCount: 0,
    /** 用户的真实定位；没有就是 null（不显示蓝点）。 */
    origin: null as { latitude: number; longitude: number } | null,
    /** 正在主动请求定位（按钮文案与防重复点击用）。 */
    locating: false,

    /**
     * 用户是否自己动过视野（拖动或捏合缩放）。
     *
     * 唯一用途是**决定要不要显示「回到全部」按钮** —— 它不再控制任何
     * 「要不要重设视野」的逻辑，因为视野已经彻底不由数据驱动了
     * （见本文件顶部「视野归谁管」）。
     *
     * 名字从 `viewLocked` 改成 `viewMoved` 就是为了说清这一点：
     * 它不「锁」任何东西，只记录「他已经动过了，所以给他一个回位的入口」。
     */
    viewMoved: false,
    /** 当前视野的说明，如「这一屏约 280 米」。 */
    viewLabel: "校园地图",
    /** 当前视野里一个标记都没有 —— 提示他可能看得太偏了。 */
    viewEmpty: false
  },

  /**
   * 与 markers 平行的一份「这个 marker 背后是什么」。
   *
   * 放在实例上而不是 `data` 里：它是纯查找用的，塞进 data 会被
   * `setData` 序列化一遍（每个条目几十个字段），白白拖慢每次点击。
   */
  groups: [] as ItemCluster[],
  singles: [] as ItemSummary[],

  /**
   * 最近一次成功的视野。缩放结束时会用它重算格子。
   *
   * 同时留着 `scale`：`getRegion` 失败时要用它兜底，而且
   * 「把视野记成用户的」需要中心与级别两份值。
   */
  view: null as (ClusterViewport & { scale: number }) | null,

  /**
   * 首次定位是否已经写过。
   *
   * 放在实例上而不是 `data`：它不参与渲染，进 `data` 只会多一次 setData。
   * 而它的作用是**保证那三个受控属性一辈子只被写一次** ——
   * 多写一次就会把用户拖到的位置贴回旧值（见本文件顶部「视野归谁管」）。
   */
  viewSeeded: false,

  onLoad() {
    this.measureNavSpace();
    /*
     * 先加载条目、再静默点亮当前位置蓝点：
     * 蓝点不参与首次视野计算，否则「定位回得快」和「回得慢」会得到两个
     * 不同的初始视野（见 decideCenter / seedInitialView）。
     */
    void this.loadItems().then(() => {
      void this.loadCurrentLocation();
    });
  },

  /**
   * 量出「状态栏 + 自定义导航栏」占的高度，交给 WXSS 给顶部浮层让位。
   *
   * 为什么必须在 JS 里量：这一页是自定义导航栏（`navigationStyle: custom`），
   * 于是 `100vh` 里**包含**了状态栏那一段；而状态栏高度各家机型不同
   * （刘海屏 44px+，老机型 20px）。浮层的 `top` 写死一个数值，在刘海屏上
   * 就会被导航栏压住。
   *
   * 算法与 app-navbar 组件里的一致（胶囊上边距 = 胶囊顶 - 状态栏高，
   * 栏高 = 胶囊高 + 上边距 × 2），只是这里只需要一个总和。
   */
  measureNavSpace() {
    let statusBarHeight = 20;
    let barHeight = 44;
    try {
      const info = typeof wx.getWindowInfo === "function"
        ? wx.getWindowInfo()
        : wx.getSystemInfoSync();
      if (info && typeof info.statusBarHeight === "number") {
        statusBarHeight = info.statusBarHeight;
      }
    } catch {
      // 用兜底值。
    }
    try {
      const capsule = wx.getMenuButtonBoundingClientRect();
      if (capsule && capsule.height > 0 && capsule.top > 0) {
        const gap = capsule.top - statusBarHeight;
        barHeight = capsule.height + (gap > 0 ? gap : 4) * 2;
      }
    } catch {
      // 用兜底值。
    }
    /*
     * WXSS 用的是 rpx，而这两个接口返回的是 px。`setData` 没法直接产出 rpx，
     * 所以按 750 / 屏宽 换算 —— 屏幕宽 375 时正好 1px = 2rpx。
     * 换算比例取不到就用 2（绝大多数机型的实际比例）。
     */
    let ratio = 2;
    try {
      const info = typeof wx.getWindowInfo === "function"
        ? wx.getWindowInfo()
        : wx.getSystemInfoSync();
      if (info && info.windowWidth > 0) {
        ratio = 750 / info.windowWidth;
      }
    } catch {
      // 用兜底比例。
    }
    this.setData({ navSpace: Math.round((statusBarHeight + barHeight) * ratio) });
  },

  onShow() {
    // 从详情页返回时刷新：可能刚编辑过位置。
    if (!this.data.loading) {
      void this.loadItems();
    }
  },

  /**
   * 已授权时静默读取当前位置，点亮地图蓝点。
   *
   * 不弹授权框：用户可能只是来看图钉。要主动定位时点 HUD 上的按钮，
   * 由 `locateMe` 走带授权的 `getCurrentLocation`。
   */
  async loadCurrentLocation() {
    const location = await getGrantedCurrentLocation();
    if (
      !location ||
      !isUsableCoordinate(location.latitude, location.longitude)
    ) {
      return;
    }
    this.setData({
      origin: {
        latitude: location.latitude,
        longitude: location.longitude
      }
    });
  },

  /** 主动请求当前位置并把地图移过去；未授权时会弹授权框。 */
  async locateMe() {
    if (this.data.locating) {
      return;
    }
    this.setData({ locating: true });
    try {
      const location = await getCurrentLocation("在地图上显示你的位置");
      if (!isUsableCoordinate(location.latitude, location.longitude)) {
        throw new Error("定位结果不可用，请稍后再试");
      }
      const origin = {
        latitude: location.latitude,
        longitude: location.longitude
      };
      this.setData({ origin });

      /*
       * 用命令式的 moveToLocation 而不是改 data.center：
       * 那三个属性是受控的，写进去会把用户之后拖到的位置贴回这里
       * （见文件顶部「视野归谁管」）。
       */
      const context = wx.createMapContext("campus-map", this);
      context.moveToLocation({
        latitude: origin.latitude,
        longitude: origin.longitude,
        fail: () => {
          wx.showToast({
            title: "定位结果不可用，请稍后再试",
            icon: "none"
          });
        }
      });
    } catch (error) {
      wx.showToast({
        title: error instanceof Error ? error.message : "未能获取当前位置",
        icon: "none",
        duration: 2600
      });
    } finally {
      this.setData({ locating: false });
    }
  },

  async loadItems() {
    this.setData({ loading: true, error: "" });
    try {
      // 不带筛选，取回全部（服务端上限 200 条），让地图尽量完整。
      const response = await listItems(NO_FILTERS);
      this.setData({ items: response.items });
      /*
       * 首次定位必须在这里做，而且**只做这一次**。
       *
       * 为什么只能做一次：`latitude`/`longitude`/`scale` 是受控属性，
       * 组件每次更新都会重新应用 —— 之后任何一次写入都会把用户拖到的
       * 位置贴回这个值。所以「首次加载把视野定在能看见全部标记的地方」
       * 与「之后再也不碰它」要一起成立（见本文件顶部「视野归谁管」）。
       *
       * 放在 `applyFilter` **之前**：`applyFilter` 会按当前 `center`/`scale`
       * 估算视野盒，先写进去它才估得对。
       */
      this.seedInitialView(response.items);
      this.applyFilter(this.data.filter, response.items);
    } catch (error) {
      this.setData({
        loading: false,
        error: describeRequestFailure(
          error instanceof Error ? error.message : undefined
        )
      });
    }
  },

  /**
   * 首次加载时把视野定在「能看见全部标记」的地方。**只调用一次。**
   *
   * 按标记的坐标跨度反推缩放级别（`fitMapScale`）。固定用
   * `CAMPUS_MAP_SCALE`（14）是不行的：校园坐标跨度约 824m × 1219m，
   * 而 14 级一屏只看得到一千米上下，边缘的标记会落在画面外 ——
   * 用户看到的地图几乎是空的，只会以为「这条没位置」。
   *
   * 已经在实例上标记过一次就不再写，这是这条规则的关键部分：
   * 再写一次就等于把用户之后拖到的位置贴回旧值。
   */
  seedInitialView(items: ItemSummary[]) {
    if (this.viewSeeded) {
      return;
    }
    this.viewSeeded = true;

    const points = items
      .filter((item) => isUsableCoordinate(item.latitude, item.longitude))
      .map((item) => ({
        latitude: item.latitude as number,
        longitude: item.longitude as number
      }));

    this.setData({
      center: this.decideCenter(items),
      scale:
        points.length > 1
          ? fitMapScale(points, VIEWPORT, CAMPUS_MAP_SCALE)
          : CAMPUS_MAP_SCALE
    });
  },

  /**
   * 按当前筛选重建标记与地图视野。
   *
   * 单独一个方法是因为切换筛选、重新加载都要走同一套计算 ——
   * 之前首页吃过亏：几处各写一遍 setData，漏字段（nearSource）导致
   * 地图留着上一次的定位蓝点。这里只在这一处算。
   */
  applyFilter(filter: MapFilter, items?: ItemSummary[]) {
    // 默认值写在函数体里而不是参数默认值：Page() 的对象字面量里 `this`
    // 没有类型标注，参数默认值位置上的 `this` 会退化成 any。
    const source = items ?? this.data.items;
    const { mappable, unmappable, total } = selectMapItems(source, filter);

    /*
     * 同一次筛选里，视野不变的话格子也不变。取上一次成功的视野，
     * 这样切筛选不会让聚合结果跳一下（格子跟着视野走）。
     */
    const cellMeters = this.view
      ? clusterCellMeters(this.view)
      : FALLBACK_CELL_METERS;

    this.render(mappable, {
      filter,
      unmappable,
      total,
      cellMeters
    });
  },

  /**
   * 把条目聚合并落成 marker。
   *
   * 抽成一个方法是因为「切筛选」和「缩放结束」两条路径的后续处理
   * 完全一样，只有格子大小不同 —— 分开写必然出现两份不同步的逻辑。
   */
  render(
    mappable: ItemSummary[],
    options: {
      filter: MapFilter;
      unmappable: number;
      total: number;
      cellMeters: number;
    }
  ) {
    const clusters = clusterItems(mappable, options.cellMeters);

    // 单个成员与多成员要分开渲染：单个用水滴图钉（能表达精确位置、
    // 且保留来源区分），多个用圆形数量图钉。
    const groups: ItemCluster[] = [];
    const singles: ItemSummary[] = [];
    for (const cluster of clusters) {
      if (cluster.items.length === 1) {
        singles.push(cluster.items[0]);
      } else {
        groups.push(cluster);
      }
    }

    const { markers: singleMarkers, mappedItems } = buildSingleMarkers(singles);
    const markers = [...buildGroupMarkers(groups), ...singleMarkers];

    // 实例上留一份，供点击时回查（见 groups/singles 的说明）。
    this.groups = groups;
    this.singles = mappedItems;

    const sources = countBySource(mappable);

    /*
     * 这里**故意不再动视野**。
     *
     * `latitude` / `longitude` / `scale` 是受控属性，而且组件每次更新都会
     * 重新应用一遍 —— 所以只要这三个属性还跟着数据走，用户拖到哪里都会被
     * 贴回旧值。之前在这里按「标记跨度」重算 center/scale，并以为
     * 「锁定之后不写就不会跳」，结果是跳得更彻底：不再写入 ≠ 不再被应用，
     * 组件更新时照样把**上一次写进去的值**贴回去。
     *
     * 所以视野只在 `seedInitialView` 里写一次，而它只从 `loadItems` 的
     * 第一次成功加载调用；之后的重新定位走 `MapContext.includePoints()`
     * （见 `recenterToFit`）。代价是切筛选时地图不再自动适配，
     * 要用户按「回到全部」—— 这是根治「跳回」必须放弃的东西。
     */

    this.setData({
      loading: false,
      filter: options.filter,
      markers,
      // 计数口径统一走 markers：图例、标题、提示里的数字必须同源，
      // 否则「14 个位置」和图上 6 个图钉会对不上，用户只会觉得错了。
      mappedCount: markers.length,
      pinCount: markers.length,
      groupCount: groups.length,
      unmappedCount: options.unmappable,
      total: options.total,
      userCount: sources.user,
      estimateCount: sources.estimate,
      // 换筛选后原来的选中项可能已经不在地图上了。
      selectedGroup: -1,
      selectedSingle: -1,
      sheet: null
    });

    /*
     * 说明文字在 setData 之后算：`viewLabelPatch` 依赖刚写进去的
     * `markers` 与当前视野盒，在 setData 之前算会拿到上一轮的旧值
     * （比如「这一屏 0 个图钉」而屏幕上已经有图钉了）。
     */
    this.refreshViewLabels();
  },

  /**
   * 按**当前实际视野**刷新顶部说明。
   *
   * `this.view` 由 `onRegionChange` 在每次视野变化后写成真实视野，
   * 或在还没有记录时用中心点 + 级别估一个（见 `ensureView`）。
   */
  refreshViewLabels() {
    this.ensureView();
    if (this.view) {
      this.setData(this.viewLabelPatch(this.view));
    }
  },

  /**
   * 保证 `this.view` 有一个可用的视野盒。
   *
   * 首次加载时 `getRegion` 还没回来，但「这一屏约 N 米」与「这一屏有没有
   * 图钉」都需要一个盒子。此时按 `data.center` + `data.scale` 估算一个 ——
   * 它们是首次定位写进去的值，能对上。
   */
  ensureView() {
    if (this.view) {
      return;
    }
    this.view = {
      ...boxFromCenterAndScale(this.data.center, this.data.scale, VIEWPORT),
      scale: this.data.scale
    };
  },

  /** 有定位就用定位，否则用所有标记的重心，最后兜底校园中心。 */
  decideCenter(mappedItems: ItemSummary[]) {
    const origin = this.data.origin;
    if (origin && isUsableCoordinate(origin.latitude, origin.longitude)) {
      return origin;
    }
    const usable = mappedItems.filter((item) =>
      isUsableCoordinate(item.latitude, item.longitude)
    );
    if (usable.length === 0) {
      return { ...CAMPUS_CENTER };
    }
    const midLatitude =
      (Math.max(...usable.map((i) => i.latitude as number)) +
        Math.min(...usable.map((i) => i.latitude as number))) /
      2;
    const midLongitude =
      (Math.max(...usable.map((i) => i.longitude as number)) +
        Math.min(...usable.map((i) => i.longitude as number))) /
      2;
    return { latitude: midLatitude, longitude: midLongitude };
  },

  selectFilter(event: WechatMiniprogram.TouchEvent) {
    const filter = event.currentTarget.dataset.filter as MapFilter;
    if (!filter || filter === this.data.filter) {
      return;
    }
    this.applyFilter(filter);
  },

  /**
   * 视野变化：记下用户视野，必要时重算聚合。
   *
   * ## 三种 `causedBy` 的处理
   *
   *   - `drag` / `scale` —— **用户**动的。记下这次视野（`this.view`），
   *       并把 `viewMoved` 置为 true（于是「回到全部」按钮出现）。
   *       拖动时**不重算聚合**：拖动不改变点与点之间的距离，格子
   *       和上次一样，重算只会白跑一遍还可能让图钉微跳。
   *   - `update` —— 我们**自己**改的（`includePoints`，或首次定位）。
   *       只重算聚合与说明，**不能**记成「用户动过」：那会让按钮
   *       在用户什么都没做的时候冒出来。
   *   - `begin` 一律忽略：手指还在动，中途重算会让图钉闪烁。
   *
   * 三个阶段刻意分开处理，是因为它们对「要不要重算聚合」的答案不同，
   * 而重算的代价是整个筛选项重新聚合一遍。
   */
  onRegionChange(
    event: WechatMiniprogram.CustomEvent<{
      type?: string;
      causedBy?: string;
    }>
  ) {
    const type = event.detail?.type;
    const causedBy = event.detail?.causedBy;
    if (type !== "end") {
      return;
    }
    if (this.data.loading || this.data.error) {
      return;
    }

    const byUser = causedBy === "drag" || causedBy === "scale";
    const context = wx.createMapContext("campus-map", this);

    /*
     * 先取当前缩放档位，再取视野盒。
     *
     * 两步分开是因为 `getScale` 比 `getRegion` 便宜也稳得多，而
     * 「用户停在哪一级」是判断聚合格子与视野说明必需的信息 ——
     * 拿不到就只能按 `data.scale` 估，而那个值只在首次定位写过，
     * 与用户当前停在哪一级可能差很远。
     *
     * `getRegion` 失败时用 `getScale` 的结果保持原样 —— 不为了
     * 一个次要字段把整次回调作废。
     */
    context.getScale({
      success: (scaleResult) => {
        const scale = scaleResult.scale;
        context.getRegion({
          success: (result) => {
            this.view = {
              southwest: {
                latitude: result.southwest.latitude,
                longitude: result.southwest.longitude
              },
              northeast: {
                latitude: result.northeast.latitude,
                longitude: result.northeast.longitude
              },
              scale
            };

            if (byUser) {
              this.markViewMoved();
            }

            // 拖动不改变「哪些点挨着」，所以只有缩放（用户或我们自己
            // 触发的）才需要重算聚合。
            if (causedBy !== "drag") {
              this.recluster();
            }
          },
          fail: () => {
            /*
             * 读不出视野盒。这不是「用户没动过」—— 他确实动了，
             * 所以照样要给出「回到全部」按钮，否则在 `getRegion` 偶发
             * 失败的机型上他拖远了就没有回位的入口。
             *
             * 视野盒读不出来不影响别的：地图的位置本来就由原生层保存，
             * 我们不写那三个属性，它就一直停在用户放的地方。
             */
            this.view = this.view ? { ...this.view, scale } : this.view;
            if (byUser) {
              this.markViewMoved();
            }
            const cell =
              VIEWPORT.width *
              metersPerPixel(scale) *
              CLUSTER_CELL_RATIO;
            this.rerenderWithCell(cell);
          }
        });
      },
      fail: () => {
        // 连缩放档位都读不到：保持原样，不打断正在操作地图的用户。
      }
    });
  },

  /**
   * 回到「能看见全部图钉」的视野。
   *
   * ## 为什么必须用命令式的 `includePoints`
   *
   * 用 `setData` 改 `data.center`/`data.scale` 是**不行**的：那三个属性是
   * 受控的，组件每次更新都会重新应用一遍 —— 也就是说，只要它们还跟着
   * 数据走，用户之后每一次拖动都会被贴回这里，问题原样复现。
   *
   * `MapContext.includePoints()` 由我们显式调用，调用一次生效一次，
   * 不受组件更新影响。这是唯一能在「冻结绑定」之后还能重新定位的办法。
   *
   * ## 交给它的坐标
   *
   * 走 `fitPointsFor`：标记太少时补上校园对角点，否则包围盒退化成一个点，
   * 地图会怼到最大级别、把那栋楼贴脸放大 —— 按「回到全部」得到这种结果
   * 比不按更糟。
   *
   * `padding` 是必需的兜底参数（官方文档标为可选，但开发者工具与部分机型
   * 缺省时会报错，项目里踩过）。上 170 让开顶部 HUD（标题 + 筛选 + 图例），
   * 下 190 让开底部 tabbar 与可能弹出的卡片；左右各 60 留一点边。
   */
  recenterToFit() {
    // 先清掉 `this.view`：它还指着用户刚才拖到的那一片。不清的话
    // `ensureView` 会认为「已经有视野」而不再重估，那句「这一屏约 N 米」，
    // 以及聚合用的格子大小，都会继续按旧视野算。
    this.view = null;
    this.setData({ viewMoved: false });

    const points = fitPointsFor(
      this.singles.map((item) => ({
        latitude: item.latitude as number,
        longitude: item.longitude as number
      }))
    );

    const context = wx.createMapContext("campus-map", this);
    context.includePoints({
      points,
      padding: [170, 60, 190, 60],
      /*
       * 失败时不提示、不回滚：这只是「视野没挪过去」，地图仍然可用，
       * 用户再拖一下就好。`includePoints` 在没有可用坐标时会失败，
       * 而那种情况下面也没有更好的落点。
       */
      fail: () => {}
    });

    // 视野说明与「这一屏有没有东西」要按新视野重算。`includePoints`
    // 会触发 `bindregionchange`（`causedBy === "update"`）把 `this.view`
    // 更新成真实视野；在那之前先按当前中心估一个，避免标题停在旧值。
    this.refreshViewLabels();
  },

  /**
   * 记下「用户自己动过视野」。
   *
   * 只改 `viewMoved`，**不**在这里刷视野说明：调用它的地方紧接着
   * 会走 `recluster()`，那条路径本来就会刷新说明（`render` 最后调
   * `refreshViewLabels`）。两处都刷等于同一次手势里做两次全量 setData，
   * 而捏合缩放本来就是最吃性能的操作。
   */
  markViewMoved() {
    if (this.data.viewMoved) {
      return;
    }
    this.setData({ viewMoved: true });
  },

  /**
   * 由视野盒算出顶部那两句说明。
   *
   * 单独一个方法：`applyFilter`（自动适配后）与 `onRegionChange`（用户拖动后）
   * 都要刷新它，两处各写一遍必然会漂移 —— 比如一边忘了算「这一屏有没有东西」，
   * 用户就会在地图上一片空白时看不到「回到全部」那条提示。
   */
  viewLabelPatch(box: ViewBox) {
    return {
      viewLabel: describeView(box),
      viewEmpty: !hasMarkerInView(box, this.data.markers)
    };
  },

  /** 用最近一次视野重算聚合。 */
  recluster() {
    if (!this.view) {
      return;
    }
    this.rerenderWithCell(clusterCellMeters(this.view));
  },

  /** 只换格子重算，不动筛选与计数口径。 */
  rerenderWithCell(cellMeters: number) {
    const { mappable, unmappable, total } = selectMapItems(
      this.data.items,
      this.data.filter
    );
    this.render(mappable, {
      filter: this.data.filter,
      unmappable,
      total,
      cellMeters
    });
  },

  /** 点标记：聚合簇弹列表，单个条目弹详情。 */
  onMarkerTap(event: WechatMiniprogram.CustomEvent<{ markerId: number }>) {
    const decoded = decodeMarkerId(
      Number(event.detail?.markerId),
      this.groups.length,
      this.singles.length
    );
    if (!decoded) {
      return;
    }

    if (decoded.kind === "group") {
      const cluster = this.groups[decoded.index];
      if (!cluster) {
        return;
      }
      this.setData({
        selectedGroup: decoded.index,
        selectedSingle: -1,
        sheet: this.toGroupSheet(cluster)
      });
      return;
    }

    const item = this.singles[decoded.index];
    if (!item) {
      return;
    }
    this.setData({
      selectedGroup: -1,
      selectedSingle: decoded.index,
      // 选中态换更大的图钉，让「点的是哪个」有明确反馈。
      markers: this.markersWithSelection(decoded.index),
      sheet: this.toSingleSheet(item)
    });
  },

  /** 重画 markers，把某个单个条目标记成选中态（聚合簇不变）。 */
  markersWithSelection(singleIndex: number): MapMarker[] {
    const { markers: singleMarkers } = buildSingleMarkers(this.singles, {
      activeIndex: singleIndex
    });
    return [...buildGroupMarkers(this.groups), ...singleMarkers];
  },

  closeSheet() {
    this.setData({
      selectedGroup: -1,
      selectedSingle: -1,
      sheet: null,
      markers: [...buildGroupMarkers(this.groups), ...buildSingleMarkers(this.singles).markers]
    });
  },

  /** 列表里点某一条：换成这一条的详情卡片。 */
  selectRow(event: WechatMiniprogram.TouchEvent) {
    const id = event.currentTarget.dataset.id as string;
    if (!id) {
      return;
    }
    const index = this.singles.findIndex((item) => item.id === id);
    if (index < 0) {
      return;
    }
    this.setData({
      selectedGroup: -1,
      selectedSingle: index,
      markers: this.markersWithSelection(index),
      sheet: this.toSingleSheet(this.singles[index])
    });
  },

  goDetail() {
    const sheet = this.data.sheet;
    if (!sheet) {
      return;
    }
    // 只有单条详情卡片才有「唯一的那一条」。聚合列表态下没有明确目标，
    // 让用户先点具体某一条（见 selectRow）—— 随手跳进第一条会答错问题。
    const id = sheet.kind === "single" ? sheet.rows[0]?.id : "";
    if (!id) {
      return;
    }
    wx.navigateTo({ url: `/pages/detail/index?id=${encodeURIComponent(id)}` });
  },

  /** 从单条详情卡片打开微信内置地图的路线规划页。 */
  navigateToSelected() {
    const sheet = this.data.sheet;
    const row = sheet && sheet.kind === "single" ? sheet.rows[0] : undefined;
    if (!row) {
      return;
    }
    const item = this.singles.find((entry) => entry.id === row.id);
    const opened = openLocationNavigation({
      latitude: item?.latitude,
      longitude: item?.longitude,
      name: item?.title,
      address: item?.location
    });
    if (!opened) {
      wx.showToast({
        title: "这条信息没有可导航的位置",
        icon: "none"
      });
    }
  },

  /**
   * 重新套用当前筛选（下拉或出错后重试）。
   */
  reload() {
    void this.loadItems();
  },

  /** 当前筛选下、能上图的条目。 */
  mappableItems(): ItemSummary[] {
    return selectMapItems(this.data.items, this.data.filter).mappable;
  },

  toSingleSheet(item: ItemSummary): SheetView {
    return {
      kind: "single",
      heading: "",
      subtitle: "",
      rows: [this.toSheetRow(item)]
    };
  },

  toGroupSheet(cluster: ItemCluster): SheetView {
    return {
      kind: "group",
      heading: `这里有 ${cluster.items.length} 条`,
      subtitle: "点某一条看详情",
      rows: cluster.items.map((item) => this.toSheetRow(item))
    };
  },

  toSheetRow(item: ItemSummary): SheetRow {
    const origin = this.data.center;
    const usable = isUsableCoordinate(item.latitude, item.longitude);

    return {
      id: item.id,
      title: item.title,
      location: item.location,
      typeLabel: item.type === "lost" ? "寻物" : "招领",
      glyph: item.type === "lost" ? "寻" : "招",
      typeClass:
        item.type === "lost" ? "sheet__glyph--lost" : "sheet__glyph--found",
      distanceLabel:
        usable && origin
          ? formatDistance(
              distanceMeters(origin, {
                latitude: item.latitude as number,
                longitude: item.longitude as number
              })
            )
          : "",
      sourceLabel: item.coordinateSource === "user" ? "发布者选点" : "地名估算",
      sourceClass:
        item.coordinateSource === "user"
          ? "sheet__source--user"
          : "sheet__source--estimate",
      canNavigate: usable
    };
  }
});
