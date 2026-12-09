import type {
  AiMatchMetadata,
  CoordinateSource,
  ItemFilters,
  ItemSummary,
  MatchMode,
  NearMetadata
} from "../../types";
import { listItems } from "../../utils/api";
import { CATEGORIES } from "../../utils/catalog";
import {
  getCurrentLocation,
  isUsableCoordinate,
  LocationCancelledError
} from "../../utils/location";
import {
  buildMarkers,
  CAMPUS_CENTER,
  decideMapCenter,
  DEFAULT_MAP_SCALE,
  describeMapScope,
  type MapMarker
} from "../../utils/map";
import {
  locationCoordinate,
  locationKeyword,
  locationLandmark,
  locationOff,
  splitTransition
} from "../../utils/location-filters";
import { fitPointsFor } from "../../utils/map-view";

const EMPTY_FILTERS: ItemFilters = {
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

const EMPTY_AI: AiMatchMetadata = {
  configured: false,
  requested: false,
  used: false,
  model: null,
  message: null
};

const CAMPUS_LANDMARKS = [
  "二校门",
  "一教",
  "六教",
  "图书馆",
  "紫荆操场",
  "桃李园",
  "水木书院"
];

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "信息暂时没有加载完成，请稍后重试";
}

function matchLabel(mode: MatchMode): string {
  if (mode === "nearby") {
    return "离你最近";
  }
  if (mode === "ai") {
    return "AI 语义排序";
  }
  if (mode === "fuzzy") {
    return "近似线索";
  }
  return "最近发布";
}

/**
 * 附近模式的说明文案。
 *
 * 必须区分坐标来源：字典估算是根据地名查出来的，误差可达百米。
 * 对估算坐标说「就在你附近」会把用户指到一个不精确的位置 ——
 * 这正是从 OneTHU 学到的教训（宁可不返回，也不要把用户指到别处）。
 */
function nearHint(near: NearMetadata | null): string {
  if (!near) {
    return "";
  }
  if (near.source === "user") {
    return `已按距离排序（${near.radiusMeters} 米内）`;
  }
  if (near.label) {
    return `以「${near.label}」为中心，约 ${near.radiusMeters} 米内`;
  }
  return `已按距离排序（${near.radiusMeters} 米内）`;
}

Page({
  data: {
    filters: { ...EMPTY_FILTERS },
    categories: ["全部类别", ...CATEGORIES],
    landmarks: CAMPUS_LANDMARKS,
    categoryIndex: 0,
    items: [] as ItemSummary[],
    total: 0,
    loading: true,
    error: "",
    showFilters: false,
    /**
     * 导航栏放大镜点击后要聚焦搜索框。
     *
     * 必须经历一次「false → true」才能再次唤起键盘：`focus` 属性一直为真时，
     * 第二次点击不会重新触发聚焦，表现为「点第二下没反应」。
     */
    focusSearch: false,
    matchLabel: "最近发布",
    aiMessage: "",
    ai: EMPTY_AI,
    requestId: 0,
    /** 附近模式是否开启。开启后列表按距离排序。 */
    nearby: false,
    /** 附近模式的说明文案，直接展示给用户。 */
    nearHint: "",
    /** 解析出来的中心地名（字典匹配时）。 */
    nearLabel: "",
    /** 坐标来源，决定地图文案与「是否敢说在你附近」。 */
    /**
     * 位置来源，决定地图是否显示蓝点、以及范围文案怎么说。
     *
     * 只有两处写它：本字段的初值，以及 loadItems 里用服务端响应覆盖。
     * 界面上切换位置模式时由 location-filters 统一产出 —— 那里保证
     * 每个转换都显式给出值，不会留下上一轮的陈旧值。
     */
    nearSource: "none" as CoordinateSource,
    /** 定位中：用于禁用按钮并给出反馈。 */
    locating: false,

    /** 地图是否展开。默认收起：地图占屏高，不该挡住列表。 */
    showMap: false,
    markers: [] as MapMarker[],
    /** 与 markers 下标一一对应，用于点击回查条目。 */
    mappedItems: [] as ItemSummary[],
    /**
     * 用户是否自己动过这张地图（拖动或捏合缩放）。
     *
     * 唯一用途是**决定要不要显示「回到全部」按钮**，不再控制任何
     * 「要不要重设视野」的逻辑 —— 视野已经彻底不由数据驱动了
     * （见 `loadItems` 里的说明）。
     */
    viewMoved: false,
    /**
     * 地图中心。显式标注为 number，而不是让 `{...CAMPUS_CENTER}` 推断出
     * 字面量类型（那样 setData 传入任意坐标都会被判类型错误）。
     */
    mapCenter: {
      latitude: CAMPUS_CENTER.latitude as number,
      longitude: CAMPUS_CENTER.longitude as number
    },
    mapScale: DEFAULT_MAP_SCALE,
    /** 有多少条信息没能上图（没有坐标），用于给用户一句解释。 */
    unmappedCount: 0,
    mapScope: "清华园全图"
  },

  /**
   * 首次定位是否已经写过。
   *
   * 放在实例上而不是 `data`：它不参与渲染，进 `data` 只会多一次 setData。
   * 而它的作用是**保证那三个受控属性一辈子只被写一次** ——
   * 多写一次就会把用户拖到的位置贴回旧值。
   */
  viewSeeded: false,

  onShow() {
    void this.loadItems(false);
  },

  /**
   * 导航栏左侧放大镜。
   *
   * 设计稿把这个圆按钮画成搜索入口，所以它必须真的**把用户送到搜索框**，
   * 而不是做一个点了没反应的装饰。只聚焦不滚动的话，搜索框还在屏幕外
   * （首页顶部是头部），用户看不出发生了什么。
   *
   * `focusSearch` 置 true 让 input 拿到焦点；用 setTimeout 复位是因为
   * `focus` 属性必须经历一次「false → true」才会触发键盘，
   * 之后再点就一直是 true、不会再弹键盘。
   */
  onNavSearch() {
    this.setData({ focusSearch: true });
    wx.pageScrollTo({ selector: ".search-card", duration: 260 });
    setTimeout(() => {
      this.setData({ focusSearch: false });
    }, 400);
  },

  /** 搜索框失焦后清掉标记，保证下次点击仍能重新聚焦。 */
  onKeywordBlur() {
    if (this.data.focusSearch) {
      this.setData({ focusSearch: false });
    }
  },

  onPullDownRefresh() {
    void this.loadItems(false, true);
  },

  /**
   * 当前生效的参照点坐标。
   *
   * 从 `filters` 里解析而不是另存一份 state：另存一份迟早会与
   * `filters` 不一致（比如重置筛选时只清了一边），
   * 那种 bug 表现为「地图中心还停在老地方」，很难查。
   */
  currentOrigin(): { latitude: number; longitude: number } | null {
    const latitude = Number(this.data.filters.lat);
    const longitude = Number(this.data.filters.lng);
    if (!this.data.filters.lat || !this.data.filters.lng) {
      return null;
    }
    if (!isUsableCoordinate(latitude, longitude)) {
      return null;
    }
    return { latitude, longitude };
  },

  /**
   * 首次加载时把地图定在「该看的地方」。**只调用一次。**
   *
   * 位置由 `decideMapCenter` 决定：有定位就用定位，否则用所有标记的重心，
   * 最后兜底校园中心。级别用 `DEFAULT_MAP_SCALE` —— 首页地图是嵌在
   * 列表里的一个小面板（560rpx 高），不需要像地图页那样按跨度反推
   * 一个刚好装下全部标记的级别；而且它默认收起，用户展开后本来就会
   * 按自己关心的那条去看。
   *
   * 已经在实例上标记过一次就不再写：那三个属性是受控的，
   * 多写一次就等于把用户之后拖到的位置贴回旧值。
   */
  seedInitialView(items: ItemSummary[]) {
    if (this.viewSeeded) {
      return;
    }
    this.viewSeeded = true;

    this.setData({
      mapCenter: decideMapCenter(this.currentOrigin(), items),
      mapScale: DEFAULT_MAP_SCALE
    });
  },

  toggleMap() {
    this.setData({ showMap: !this.data.showMap });
  },

  /**
   * 首页地图的视野变化。
   *
   * 比地图页简单：这一页不做聚合，所以不需要按视野重算任何东西 ——
   * 只做一件事，把「用户动过视野」记下来，于是「回到全部」按钮出现。
   *
   * 只认 `drag` / `scale`：`causedBy === "update"` 是我们自己
   * （`includePoints`，或首次定位）触发的，当成用户意图会让按钮
   * 在他什么都没做的时候冒出来。
   *
   * 视野本身不需要在这里记：`latitude`/`longitude`/`scale` 已经不再
   * 跟着数据走（见 `loadItems` 里的说明），原生层自己保存用户的位置。
   */
  onRegionChange(
    event: WechatMiniprogram.CustomEvent<{
      type?: string;
      causedBy?: string;
    }>
  ) {
    if (event.detail?.type !== "end") {
      return;
    }
    const causedBy = event.detail?.causedBy;
    if (causedBy !== "drag" && causedBy !== "scale") {
      return;
    }
    if (this.data.viewMoved) {
      return;
    }
    // 已经记过就不用再 setData：拖动的 `end` 事件会连续触发，
    // 每次 setData 都是白跑一趟渲染。
    this.setData({ viewMoved: true });
  },

  /**
   * 首页地图的「回到全部」：把视野挪回「按当前筛选该看到的位置」。
   *
   * 与地图页一样必须走**命令式**的 `includePoints`：`mapCenter`/`mapScale`
   * 是受控属性，用 `setData` 改它们会让组件在之后每次更新时都把这里
   * 贴回去 —— 那正是「无论怎么拖动都挪回原位」的成因。
   *
   * 首页的标记不聚合，所以直接把手上的标记坐标交出去。
   */
  recenterMap() {
    this.setData({ viewMoved: false });

    const points = this.data.markers.map((marker) => ({
      latitude: marker.latitude,
      longitude: marker.longitude
    }));
    // 首页地图面板默认收起、且用户可以只看一两条，点太少时包围盒会
    // 退化成一个点，地图怼到最大级别 —— 补上校园对角点兜住级别。
    const fitted = fitPointsFor(points);

    const context = wx.createMapContext("home-map", this);
    context.includePoints({
      points: fitted,
      /*
       * `padding` 是兜底参数（官方标为可选，但开发者工具与部分机型缺省时
       * 会报错）。首页地图高 560rpx，上 80 让开面板标题，下 80 留出
       * 圆角与提示行。
       */
      padding: [80, 40, 80, 40],
      // 失败不回滚：只是视野没挪过去，地图仍然可用。
      fail: () => {}
    });
  },

  /**
   * 点地图上的标记 → 打开对应条目。
   *
   * 用 `data-index` 而不是 marker id：`buildMarkers` 已保证
   * `mappedItems` 与 `markers` 下标一一对应，直接回查即可。
   */
  onMarkerTap(event: WechatMiniprogram.CustomEvent<{ markerId: number }>) {
    const index = Number(event.detail?.markerId);
    const item = this.data.mappedItems[index];
    if (!item) {
      return;
    }
    wx.navigateTo({
      url: `/pages/detail/index?id=${encodeURIComponent(item.id)}`
    });
  },

  async loadItems(ai: boolean, fromPullDown = false) {
    const requestId = this.data.requestId + 1;
    this.setData({ requestId, loading: true, error: "" });

    try {
      const response = await listItems(this.data.filters, ai);
      if (requestId !== this.data.requestId) {
        return;
      }

      // 地图数据与列表用同一份结果构造，避免两者不一致
      // （「列表里有 3 条、地图上只有 1 个点」会让用户怀疑数据错了）。
      const { markers, mappedItems } = buildMarkers(response.items);
      const origin = this.currentOrigin();

      /*
       * 标记每次都换（那是数据），**视野一个字节都不再动**。
       *
       * `mapCenter` / `mapScale` 是受控属性，而且组件每次更新都会重新
       * 应用一遍 —— 所以只要它们还跟着数据走，用户拖到哪里都会被贴回旧值。
       * 这一页触发重新加载的时机非常多：下拉刷新、改筛选、从地图页或
       * 详情页返回（`onShow`），之前几乎任何操作都会让地图跳回原位。
       *
       * 所以视野只在下面的 `seedInitialView` 里写一次，之后的重新定位
       * 走命令式的 `includePoints`（见 `recenterMap`）。
       * 代价：改筛选时地图不再自动重新居中，要用户按「回到全部」。
       */
      this.seedInitialView(response.items);

      this.setData({
        items: response.items,
        total: response.total,
        matchLabel: matchLabel(response.matchMode),
        nearHint: nearHint(response.near),
        nearSource: response.near?.source ?? "none",
        aiMessage: response.ai.message ?? "",
        ai: response.ai,
        loading: false,
        markers,
        mappedItems,
        unmappedCount: response.items.length - markers.length,
        mapScope: describeMapScope(
          response.near?.source ?? "none",
          response.near?.label ?? this.data.nearLabel
        )
      });
    } catch (error) {
      if (requestId !== this.data.requestId) {
        return;
      }
      this.setData({
        loading: false,
        error: errorMessage(error)
      });
    } finally {
      if (fromPullDown) {
        wx.stopPullDownRefresh();
      }
    }
  },

  /**
   * 打开 / 关闭「附近」。
   *
   * 打开时**才**去请求定位 —— 不在 onShow 里自动调。原因：
   * `wx.getLocation` 有类目限制，未开通时会失败；自动调用会让每次进页面
   * 都弹一次授权或报一次错，而用户根本没想用这个功能。
   */
  async toggleNearby() {
    if (this.data.nearby) {
      // 关闭：整体切回「无位置筛选」。字段清理由 locationOff 统一决定，
      // 页面不再自己拼字段名 —— 之前手工拼漏了 nearSource。
      const off = splitTransition(locationOff(this.data.filters));
      this.setData({ ...off.state }, () => {
        this.setData({ ...off.filterPatch }, () => void this.loadItems(false));
      });
      return;
    }

    this.setData({ locating: true });
    try {
      const location = await getCurrentLocation();
      if (!isUsableCoordinate(location.latitude, location.longitude)) {
        throw new Error("定位结果不可用，请改用下面的地点筛选");
      }
      const on = splitTransition(locationCoordinate(location));
      this.setData({ locating: false, ...on.state }, () => {
        this.setData({ ...on.filterPatch }, () => void this.loadItems(false));
      });
    } catch (error) {
      this.setData({ locating: false });
      if (error instanceof LocationCancelledError) {
        return;
      }
      wx.showToast({
        title: errorMessage(error),
        icon: "none",
        duration: 2600
      });
    }
  },

  /**
   * 用某个校园地名做附近筛选。
   *
   * 走的是服务端的地名模糊匹配（`near` 参数），所以「第六教学楼」
   * 和「六教」都能命中同一个地点 —— 用户不必知道标准写法。
   */
  selectNearbyLandmark(event: WechatMiniprogram.TouchEvent) {
    const landmark = String(event.currentTarget.dataset.landmark ?? "");
    const alreadyActive =
      this.data.nearby && this.data.filters.near === landmark;

    if (alreadyActive) {
      // 再点一次同一个 chip = 关闭。与 toggleNearby 走同一条关闭路径，
      // 保证两处不会各自漏清字段。
      const off = splitTransition(locationOff(this.data.filters));
      this.setData({ ...off.state }, () => {
        this.setData({ ...off.filterPatch }, () => void this.loadItems(false));
      });
      return;
    }

    const on = splitTransition(locationLandmark(landmark));
    this.setData({ ...on.state }, () => {
      this.setData({ ...on.filterPatch }, () => void this.loadItems(false));
    });
  },

  onKeywordInput(event: WechatMiniprogram.Input) {
    this.setData({
      "filters.q": event.detail.value
    });
  },

  onKeywordConfirm() {
    void this.loadItems(false);
  },

  search() {
    void this.loadItems(false);
  },

  runAiSearch() {
    if (!this.data.filters.q.trim()) {
      wx.showToast({
        title: "请先输入要寻找的物品",
        icon: "none"
      });
      return;
    }
    void this.loadItems(true);
  },

  selectType(event: WechatMiniprogram.TouchEvent) {
    const type = (event.currentTarget.dataset.type ?? "") as
      | ""
      | "lost"
      | "found";
    this.setData(
      {
        "filters.type": type
      },
      () => void this.loadItems(false)
    );
  },

  selectLandmark(event: WechatMiniprogram.TouchEvent) {
    const landmark = String(event.currentTarget.dataset.landmark ?? "");
    const next = this.data.filters.location === landmark ? "" : landmark;
    /*
     * 地名筛选与「附近」互斥：前者是「按名字精确过滤」，后者是「按距离排序」。
     * 同时生效会让用户看到「筛了六教、结果却按图书馆的距离排序」
     * 这种自相矛盾的状态。
     *
     * 用 locationKeyword 而不是手工拼字段：手写的那版在取消选中时
     * 只清了 `nearby`/`nearHint`，把 `nearSource` 留成了上一轮的值，
     * 于是列表已经回到普通模式、地图却还挂着旧定位的蓝点。
     */
    const transition = locationKeyword(next);
    const patch = splitTransition(transition);
    this.setData({ ...patch.state }, () => {
      this.setData({ ...patch.filterPatch }, () => void this.loadItems(false));
    });
  },

  toggleFilters() {
    this.setData({
      showFilters: !this.data.showFilters
    });
  },

  onCategoryChange(event: WechatMiniprogram.PickerChange) {
    const categoryIndex = Number(event.detail.value);
    this.setData(
      {
        categoryIndex,
        "filters.category":
          categoryIndex === 0 ? "" : this.data.categories[categoryIndex]
      },
      () => void this.loadItems(false)
    );
  },

  onLocationInput(event: WechatMiniprogram.Input) {
    // 手打地名 = 切到「按名字精确筛」，因此要退出附近模式：
    // 附近模式要求不加 location 过滤，否则跨地点的附近结果会被砍掉。
    const patch = splitTransition(locationKeyword(event.detail.value));
    this.setData({ ...patch.state });
    this.setData({ ...patch.filterPatch });
  },

  onFromChange(event: WechatMiniprogram.PickerChange) {
    this.setData({
      "filters.from": String(event.detail.value)
    });
  },

  onToChange(event: WechatMiniprogram.PickerChange) {
    this.setData({
      "filters.to": String(event.detail.value)
    });
  },

  applyFilters() {
    void this.loadItems(false);
  },

  resetFilters() {
    // 重置也必须走同一套转换：之前手工清字段时漏过 nearSource，
    // 造成「按钮显示未开启、请求却还带着坐标」的不一致。
    const off = splitTransition(locationOff(EMPTY_FILTERS));
    this.setData({ filters: { ...EMPTY_FILTERS }, categoryIndex: 0 });
    this.setData({ ...off.state }, () => void this.loadItems(false));
  },

  goPublish() {
    wx.navigateTo({
      url: "/pages/publish/index"
    });
  },

  goMap() {
    wx.navigateTo({
      url: "/pages/map/index"
    });
  }
});
