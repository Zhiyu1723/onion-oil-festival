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
 */
import { listItems } from "../../utils/api";
import { describeRequestFailure } from "../../utils/request-failure";
import {
  distanceMeters,
  formatDistance,
  isUsableCoordinate
} from "../../utils/location";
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
    origin: null as { latitude: number; longitude: number } | null
  },

  /**
   * 与 markers 平行的一份「这个 marker 背后是什么」。
   *
   * 放在实例上而不是 `data` 里：它是纯查找用的，塞进 data 会被
   * `setData` 序列化一遍（每个条目几十个字段），白白拖慢每次点击。
   */
  groups: [] as ItemCluster[],
  singles: [] as ItemSummary[],

  /** 最近一次成功的视野。缩放结束时会用它重算格子。 */
  view: null as ClusterViewport | null,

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
    const scale =
      points.length > 1
        ? fitMapScale(points, VIEWPORT, CAMPUS_MAP_SCALE)
        : CAMPUS_MAP_SCALE;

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
      scale,
      // 换筛选后原来的选中项可能已经不在地图上了。
      selectedGroup: -1,
      selectedSingle: -1,
      sheet: null,
      center: this.decideCenter(mappedItems)
    });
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
   * 缩放结束时重算聚合。
   *
   * 只处理 `type === "end"` 且 `causedBy === "scale"`：
   *   - `begin` 时不重算 —— 手指还在捏合，中途重算会让图钉闪烁；
   *   - `drag` 时不重算 —— 拖动不改变点与点之间的距离，格子和
   *     上次一样，重算只会白跑一遍还可能让图钉微跳；
   *   - `update` 也重算，因为那是我们自己改的视野（切筛选后重设
   *     scale），格子必须跟着更新。
   *
   * 实测拿到的 `scale` 不能直接用：它是界面上的缩放档位，
   * 「哪些点算挨着」要看**视野范围**。所以回调里再取一次
   * `MapContext.getRegion()`（基础库 1.4.0，比聚合本身还老，稳）。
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
    if (causedBy === "drag") {
      return;
    }
    if (this.data.loading || this.data.error) {
      return;
    }

    const context = wx.createMapContext("campus-map", this);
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
          }
        };
        this.recluster();
      },
      fail: () => {
        // 拿不到视野就退回按 scale 估算；再取不到就保持原样。
        // 不弹错误提示：用户正在缩放地图，聚合粒度粗一点不值得打断他。
        context.getScale({
          success: (scaleResult) => {
            const cell =
              VIEWPORT.width *
              metersPerPixel(scaleResult.scale) *
              CLUSTER_CELL_RATIO;
            this.rerenderWithCell(cell);
          },
          fail: () => undefined
        });
      }
    });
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
