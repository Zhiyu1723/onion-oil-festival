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
 */
import { listItems } from "../../utils/api";
import { describeRequestFailure } from "../../utils/request-failure";
import {
  distanceMeters,
  formatDistance,
  isUsableCoordinate
} from "../../utils/location";
import {
  buildMarkers,
  CAMPUS_CENTER,
  type MapMarker
} from "../../utils/map";
import {
  countBySource,
  fitMapScale,
  selectMapItems,
  type MapFilter
} from "../../utils/map-page";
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

/** 点选标记后底部卡片里的条目视图。 */
interface SheetView {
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

Page({
  data: {
    loading: true,
    error: "",
    items: [] as ItemSummary[],
    filter: "all" as MapFilter,

    markers: [] as MapMarker[],
    /** 当前选中标记在 markers 里的下标；-1 表示没选。 */
    selectedIndex: -1,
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
    /** 用户的真实定位；没有就是 null（不显示蓝点）。 */
    origin: null as { latitude: number; longitude: number } | null
  },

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
    const { markers, mappedItems } = buildMarkers(mappable);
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
    const points = mappedItems.map((item) => ({
      latitude: item.latitude as number,
      longitude: item.longitude as number
    }));
    const scale =
      points.length > 1
        ? fitMapScale(points, VIEWPORT, CAMPUS_MAP_SCALE)
        : CAMPUS_MAP_SCALE;

    this.setData({
      loading: false,
      filter,
      markers,
      mappedCount: markers.length,
      unmappedCount: unmappable,
      total,
      userCount: sources.user,
      estimateCount: sources.estimate,
      scale,
      // 换筛选后原来的选中项可能已经不在地图上了。
      selectedIndex: -1,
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

  /** 点标记：底部弹出对应条目的卡片。 */
  onMarkerTap(event: WechatMiniprogram.CustomEvent<{ markerId: number }>) {
    const index = Number(event.detail?.markerId);
    if (!Number.isFinite(index) || index < 0) {
      return;
    }
    const item = (this.markersForSheet() ?? [])[index];
    if (!item) {
      return;
    }

    this.setData({
      selectedIndex: index,
      // 选中态换更大的图钉，让「点的是哪个」有明确反馈。
      markers: buildMarkers(this.mappableItems(), {
        activeIndex: index
      }).markers,
      sheet: this.toSheetView(item, index)
    });
  },

  closeSheet() {
    this.setData({
      selectedIndex: -1,
      sheet: null,
      markers: buildMarkers(this.mappableItems()).markers
    });
  },

  goDetail() {
    const sheet = this.data.sheet;
    if (!sheet) {
      return;
    }
    wx.navigateTo({
      url: `/pages/detail/index?id=${encodeURIComponent(sheet.id)}`
    });
  },

  /**
   * 重新套用当前筛选（下拉或出错后重试）。
   */
  reload() {
    void this.loadItems();
  },

  /** 当前筛选下、能上图的条目。用于在标记与条目之间回查。 */
  mappableItems(): ItemSummary[] {
    return selectMapItems(this.data.items, this.data.filter).mappable;
  },

  markersForSheet(): ItemSummary[] {
    return this.mappableItems();
  },

  toSheetView(item: ItemSummary, index: number): SheetView {
    const origin = this.data.center;
    const usable = isUsableCoordinate(item.latitude, item.longitude);

    return {
      id: item.id,
      title: item.title,
      location: item.location,
      typeLabel: item.type === "lost" ? "寻物" : "招领",
      glyph: item.type === "lost" ? "寻" : "招",
      typeClass: item.type === "lost" ? "sheet__glyph--lost" : "sheet__glyph--found",
      distanceLabel:
        usable && origin
          ? formatDistance(
              distanceMeters(
                origin,
                {
                  latitude: item.latitude as number,
                  longitude: item.longitude as number
                }
              )
            )
          : "",
      sourceLabel:
        item.coordinateSource === "user" ? "发布者选点" : "地名估算",
      sourceClass:
        item.coordinateSource === "user"
          ? "sheet__source--user"
          : "sheet__source--estimate"
    };
  }
});
