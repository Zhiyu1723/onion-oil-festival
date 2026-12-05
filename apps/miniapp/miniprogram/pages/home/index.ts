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
    nearSource: "none" as CoordinateSource,
    /** 定位中：用于禁用按钮并给出反馈。 */
    locating: false,

    /** 地图是否展开。默认收起：地图占屏高，不该挡住列表。 */
    showMap: false,
    markers: [] as MapMarker[],
    /** 与 markers 下标一一对应，用于点击回查条目。 */
    mappedItems: [] as ItemSummary[],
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

  onShow() {
    void this.loadItems(false);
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

  toggleMap() {
    this.setData({ showMap: !this.data.showMap });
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
        mapCenter: decideMapCenter(origin, response.items),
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
      // 关闭：清掉坐标与地名，回到普通列表。
      this.setData(
        { nearby: false, nearHint: "", nearLabel: "" },
        () => {
          this.setData(
            { "filters.lat": "", "filters.lng": "", "filters.near": "" },
            () => void this.loadItems(false)
          );
        }
      );
      return;
    }

    this.setData({ locating: true });
    try {
      const location = await getCurrentLocation();
      if (!isUsableCoordinate(location.latitude, location.longitude)) {
        throw new Error("定位结果不可用，请改用下面的地点筛选");
      }
      this.setData(
        {
          locating: false,
          nearby: true,
          nearLabel: "",
          nearSource: "user",
          "filters.lat": String(location.latitude),
          "filters.lng": String(location.longitude),
          "filters.near": "",
          // 坐标定位时，地点文本筛选会让结果过窄，一并清掉。
          "filters.location": ""
        },
        () => void this.loadItems(false)
      );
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
      this.setData(
        { nearby: false, nearHint: "", nearLabel: "" },
        () => {
          this.setData(
            { "filters.near": "" },
            () => void this.loadItems(false)
          );
        }
      );
      return;
    }

    this.setData(
      {
        nearby: true,
        nearLabel: landmark,
        "filters.near": landmark,
        // 地名与坐标互斥：同时给时服务端会用坐标，
        // 那这里选的「中心」就被忽略了。必须清掉坐标。
        "filters.lat": "",
        "filters.lng": "",
        // 同理清掉 location：否则服务端的 LIKE 过滤会先按名字砍掉一批，
        // 「图书馆附近的六教线索」这类跨地点的附近结果就永远搜不出来，
        // 而用户以为自己是在看「图书馆附近有什么」。
        "filters.location": ""
      },
      () => void this.loadItems(false)
    );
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
    // 地名筛选与附近是两条互斥的路径：地名筛选是「精确按名字过滤」，
    // 附近是「按距离排序」。同时开着会让用户看到「筛选了六教、结果却按
    // 图书馆的距离排序」这种自相矛盾的状态，所以开一个就关掉另一个。
    this.setData(
      {
        "filters.location": next,
        nearby: next ? false : this.data.nearby,
        nearHint: next ? "" : this.data.nearHint,
        nearLabel: next ? "" : this.data.nearLabel,
        "filters.lat": next ? "" : this.data.filters.lat,
        "filters.lng": next ? "" : this.data.filters.lng,
        "filters.near": next ? "" : this.data.filters.near
      },
      () => void this.loadItems(false)
    );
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
    // 手打地名时退出附近模式：用户改成了「按名字精确筛」，
    // 而附近模式要求不加 location 过滤（否则跨地点的附近结果会被砍掉）。
    this.setData({
      "filters.location": event.detail.value,
      nearby: false,
      nearHint: "",
      nearLabel: "",
      "filters.lat": "",
      "filters.lng": "",
      "filters.near": ""
    });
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
    this.setData(
      {
        filters: { ...EMPTY_FILTERS },
        categoryIndex: 0,
        // 重置必须连附近状态一起清掉，否则会出现
        // 「按钮显示未开启、请求却还带着坐标」的不一致。
        nearby: false,
        nearHint: "",
        nearLabel: "",
        nearSource: "none"
      },
      () => void this.loadItems(false)
    );
  },

  goPublish() {
    wx.navigateTo({
      url: "/pages/publish/index"
    });
  }
});
