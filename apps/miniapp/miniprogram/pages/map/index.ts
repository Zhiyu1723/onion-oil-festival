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
 * `latitude` / `longitude` / `scale` 是受控属性，`data` 里是什么值组件就照
 * 什么摆。所以**每次重新加载都必须决定「要不要把视野换掉」**，
 * 而不是无条件重设 —— 无条件重设的后果是用户拖到食堂、切个筛选就被拽回原位，
 * 看起来像地图不能自由拖拽。
 *
 * 规则与判断都在 `utils/map-view.ts`：用户没动过就自动适配（切筛选要能看到
 * 新的点），动过之后就归用户，直到他自己按「回到全部」。
 */
import { listItems } from "../../utils/api";
import { describeRequestFailure } from "../../utils/request-failure";
import {
  distanceMeters,
  formatDistance,
  isUsableCoordinate
} from "../../utils/location";
import {
  boxFromCenterAndScale,
  describeView,
  hasMarkerInView,
  shouldSetInitialView,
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

    /**
     * 用户是否自己动过视野（拖动或捏合缩放）。
     *
     * 为 true 之后，重新加载 / 切换筛选**都不再**改 `center` 与 `scale`，
     * 只换标记 —— 这样他放大看的那栋楼不会被拽走。
     * 只有他自己按「回到全部」或重新定位时才复位。
     */
    viewLocked: false,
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

  onLoad() {
    void this.loadItems();
  },

  onShow() {
    // 从详情页返回时刷新：可能刚编辑过位置。
    if (!this.data.loading) {
      void this.loadItems();
    }
  },

  async loadItems() {
    this.setData({ loading: true, error: "" });
    try {
      // 不带筛选，取回全部（服务端上限 200 条），让地图尽量完整。
      const response = await listItems(NO_FILTERS);
      this.setData({ items: response.items });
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
     * 视野：没有定位时让所有标记都进画面。
     *
     * 第一版固定用 DEFAULT_MAP_SCALE（17），结果校园尺度的坐标
     * （跨度 824m × 1219m）大部分落在画面外 —— 地图看起来几乎是空的。
     * 所以这里按实际坐标跨度反推缩放级别。
     *
     * 只有一个标记时**不给**默认级别：那会算出最高级别、直接怼到那一栋楼上，
     * 用户看不出周围还有什么，反而以为地图坏了。只有一条时保持校园全图，
     * 让他能自己捏合放大。
     */
    const points = mappable
      .filter((item) => isUsableCoordinate(item.latitude, item.longitude))
      .map((item) => ({
        latitude: item.latitude as number,
        longitude: item.longitude as number
      }));

    /*
     * 视野归谁管 —— 这是「能不能自由拖拽缩放」的关键一步。
     *
     * 用户动过视野（拖动 / 捏合）之后就不再重设 `center` 与 `scale`：
     * `latitude`/`longitude`/`scale` 是受控属性，重设一次就等于把他
     * 刚拖到的位置拽回算出来的地方。而他触发重新加载的时机非常多 ——
     * 下拉刷新、切筛选、**从详情页返回**（`onShow`），所以之前
     * 几乎任何操作都会让地图跳回原位。
     *
     * 没动过的时候仍然自动适配：否则切到「招领」后地图会停在
     * 一个没有招领标记的地方，用户以为数据丢了。
     */
    const refit = shouldSetInitialView(
      this.data.viewLocked,
      this.view !== null
    );
    const autoScale =
      points.length > 1
        ? fitMapScale(points, VIEWPORT, CAMPUS_MAP_SCALE)
        : CAMPUS_MAP_SCALE;
    const viewPatch = refit
      ? { scale: autoScale, center: this.decideCenter(mappedItems) }
      : // 锁定期间连 center/scale 字段都不放进 patch。
        // 放进去即使是同一个值，也会让 `<map>` 走一次属性更新；
        // 少一次更新就少一次「看起来像跳了一下」的机会。
        {};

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
      sheet: null,
      ...viewPatch
    });

    /*
     * 说明文字在 setData 之后算：`viewLabelPatch` 依赖刚写进去的
     * `markers` / `userCount` / `estimateCount` 与新的 `center`，
     * 在 setData 之前算会拿到上一轮的旧值（比如「这一屏 0 个选点」
     * 而屏幕上已经有图钉了）。
     *
     * 传 `refit`：视野刚被我们重算过，`this.view` 必须跟着换成
     * 与新的 center/scale 一致的盒子。（锁定时 refit 为 false，
     * 此时 this.view 保留用户真实视野，正是我们要的。）
     */
    this.refreshViewLabels(refit);
  },

  /**
   * 按**当前实际视野**刷新顶部说明，并在视野被重算时同步 `this.view`。
   *
   * ## 为什么需要 `refit` 这个参数
   *
   * `this.view` 是「用户现在看的是哪一片」，聚合格子与那句「这一屏约 N 米」
   * 都由它算。而 `center` / `scale` 变了之后，如果不同步 `this.view`，
   * 它会继续指着一个**已经不成立**的视野盒 —— 症状是用户按「回到全部」后
   * 标题还写着刚才的「约 120 米」，聚合也按那个旧视野分格。
   *
   * 所以凡是重设了 `center` / `scale` 的地方都必须传 `refit: true`：
   * 那说明视野是我们算出来的，用中心点 + 级别重新估一个盒子即可。
   * 用户自己拖动时不要传 —— 那种情况 `this.view` 已经由
   * `getRegion` 写成了真实视野，用估算覆盖它反而更不准。
   */
  refreshViewLabels(refit = false) {
    if (refit || !this.view) {
      this.view = {
        ...boxFromCenterAndScale(this.data.center, this.data.scale, VIEWPORT),
        scale: this.data.scale
      };
    }
    this.setData(this.viewLabelPatch(this.view));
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
   * 视野变化：记录用户视野，必要时重算聚合。
   *
   * ## 两种 `causedBy` 必须分开对待
   *
   *   - `drag` / `scale` —— **用户**动的。要：
   *       1. 记下这次视野（`this.view`，同时把 `viewLocked` 置为 true），
   *          从此重新加载不再重设 `center` / `scale`；
   *       2. 更新顶部那句视野说明（「这一屏约 N 米」）。
   *       拖动时**不重算聚合**：拖动不改变点与点之间的距离，格子
   *       和上次一样，重算只会白跑一遍还可能让图钉微跳。
   *   - `update` —— **我们自己**改的（`setData` 重设视野触发）。
   *       只重算聚合，**绝不能**记成「用户的选择」：把它当成用户意图的话，
   *       第一次加载就会立刻把视野锁上，之后切筛选再也不重新居中 ——
   *       那等于用另一个 bug 换掉这个 bug。
   *   - `begin` 一律忽略：手指还在动，中途重算会让图钉闪烁。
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
     * 「用户停在哪一级」是锁定视野必需的信息：只要它是用户手动缩放的，
     * 不取到就只能拿 `data.scale` 兜底，而那个值可能已经被我们改过。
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
              this.lockViewToUser();
            }

            // 拖动不改变「哪些点挨着」，所以只有缩放（用户或我们自己
            // 触发的）才需要重算聚合。
            if (causedBy !== "drag") {
              this.recluster();
            }
          },
          fail: () => {
            /*
             * 读不出视野盒，但用户的意图仍然是「我想停在这儿」，
             * 这与我们能不能读出他的视野盒无关。所以照样锁住 ——
             * 否则在 `getRegion` 偶发失败的机型上，地图还是会被拽回原位。
             *
             * 此时复现不了他的具体位置（没读到盒），但中心点也没有被
             * 改动过，继续用 `data.center` 就还是他停的地方。
             */
            this.view = this.view
              ? { ...this.view, scale }
              : this.view;
            if (byUser) {
              this.setData({ viewLocked: true });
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
   * 这是视野锁的**唯一出口**，用户必须有一条明确的路走回来：
   * 锁定之后我们不再自动重设视野，所以没有它，他拖到校园外
   * 就只能一路拖回来。加锁与给出口要一起做，只加锁是把
   * 「不再乱跳」换成「回不去了」。
   *
   * 复位后 `viewLocked` 变回 false，于是又回到「自动适配」状态 ——
   * 接下来切筛选会重新居中，这与用户按下按钮的意图一致（他要看全部）。
   */
  recenterToFit() {
    /*
     * 清掉 `this.view`：它还指着用户刚才拖到的那一片。不清的话
     * `refreshViewLabels(refit)` 会以为「视野已经有记录」而跳过重算 ——
     * 中心与级别明明已经复位了，那句「这一屏约 N 米」却还写着旧值。
     */
    this.view = null;
    this.setData({ viewLocked: false });
    // applyFilter 会按当前标记重算 center 与 scale，并刷新视野说明
    // 与「这一屏有没有东西」。
    this.applyFilter(this.data.filter);
  },

  /**
   * 把视野标记为「用户自己定的」。
   *
   * 只改 `viewLocked`，**不**在这里刷视野说明：调用它的地方紧接着
   * 会走 `recluster()`，那条路径本来就会刷新说明（`render` 最后调
   * `refreshViewLabels`）。两处都刷等于同一次手势里做两次全量 setData，
   * 而捏合缩放本来就是最吃性能的操作。
   *
   * 唯一例外是读不出视野盒那个分支：那时没有 `this.view` 可用，
   * 走不到 `recluster` 的说明刷新，所以它单独刷一次。
   */
  lockViewToUser() {
    this.setData({ viewLocked: true });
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
          : "sheet__source--estimate"
    };
  }
});
