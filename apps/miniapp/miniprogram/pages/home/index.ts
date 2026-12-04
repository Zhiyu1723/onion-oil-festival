import type {
  AiMatchMetadata,
  ItemFilters,
  ItemSummary,
  MatchMode
} from "../../types";
import { listItems } from "../../utils/api";
import { CATEGORIES } from "../../utils/catalog";

const EMPTY_FILTERS: ItemFilters = {
  q: "",
  type: "",
  category: "",
  location: "",
  from: "",
  to: ""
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
  if (mode === "ai") {
    return "AI 语义排序";
  }
  if (mode === "fuzzy") {
    return "近似线索";
  }
  return "最近发布";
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
    requestId: 0
  },

  onShow() {
    void this.loadItems(false);
  },

  onPullDownRefresh() {
    void this.loadItems(false, true);
  },

  async loadItems(ai: boolean, fromPullDown = false) {
    const requestId = this.data.requestId + 1;
    this.setData({ requestId, loading: true, error: "" });

    try {
      const response = await listItems(this.data.filters, ai);
      if (requestId !== this.data.requestId) {
        return;
      }
      this.setData({
        items: response.items,
        total: response.total,
        matchLabel: matchLabel(response.matchMode),
        aiMessage: response.ai.message ?? "",
        ai: response.ai,
        loading: false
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
    this.setData(
      {
        "filters.location": next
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
    this.setData({
      "filters.location": event.detail.value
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
        categoryIndex: 0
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
