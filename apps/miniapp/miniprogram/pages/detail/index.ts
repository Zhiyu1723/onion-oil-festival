import { resolveAssetUrl } from "../../config";
import type {
  AiMatchMetadata,
  ItemDetail,
  ItemMatchesResponse,
  ItemSummary
} from "../../types";
import { createClaim, getItem, getMatches } from "../../utils/api";
import {
  formatDateTime,
  statusLabel,
  typeGlyph,
  typeLabel
} from "../../utils/catalog";
import {
  isUsableCoordinate,
  openLocationNavigation
} from "../../utils/location";
import {
  buildMarkers,
  CAMPUS_CENTER,
  DEFAULT_MAP_SCALE,
  mapNoteFor,
  type MapMarker
} from "../../utils/map";

interface DetailViewModel {
  id: string;
  type: "lost" | "found";
  glyph: string;
  typeLabel: string;
  statusLabel: string;
  statusClass: string;
  title: string;
  category: string;
  location: string;
  occurredAt: string;
  createdAt: string;
  description: string;
  claimCount: number;
  isOwner: boolean;
  canClaim: boolean;
}

const EMPTY_AI: AiMatchMetadata = {
  configured: false,
  requested: true,
  used: false,
  model: null,
  message: null
};

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "信息暂时没有加载完成，请稍后再试";
}

Page({
  data: {
    id: "",
    loading: true,
    error: "",
    item: null as ItemDetail | null,
    view: null as DetailViewModel | null,
    images: [] as string[],
    matches: [] as ItemSummary[],
    matchesLoading: true,
    matchesError: "",
    matchesLabel: "本地线索匹配",
    matchesAi: EMPTY_AI,
    showClaimForm: false,
    claimDescription: "",
    claimContact: "",
    claimSubmitting: false,
    claimError: "",

    /** 位置地图：只有条目有坐标时才显示。 */
    mapMarkers: [] as MapMarker[],
    /** 地图说明（标题右侧短句）。按坐标来源分档，见 mapNoteFor。 */
    mapNote: "",
    /** 地图下方提示。与 mapNote 由同一个函数产出，不会互相矛盾。 */
    mapHint: "",
    mapCenter: {
      latitude: CAMPUS_CENTER.latitude as number,
      longitude: CAMPUS_CENTER.longitude as number
    },
    mapScale: DEFAULT_MAP_SCALE,
    hasCoordinate: false,
    /** 刚去过编辑页：`onShow` 据此判断要不要静默刷新（见 onShow 的说明）。 */
    editPending: false
  },

  onLoad(options: Record<string, string | undefined>) {
    const id = options.id ?? "";
    if (!id) {
      this.setData({
        loading: false,
        error: "没有找到这条信息"
      });
      return;
    }

    this.setData({ id });
    void this.loadDetail();
  },

  /**
   * 从编辑页返回时静默地重新拉一次。
   *
   * 两件事要同时满足：
   *
   * 1. **必须刷新**。详情页原本只在 `onLoad` 拉数据，所以「编辑 → 返回」看到的
   *    还是旧内容，用户会以为改动没保存。
   * 2. **不能闪**。`onShow` 在 `wx.previewImage` 关闭时也会触发，而 `loadDetail()`
   *    会置 `loading`，那一置就会把整页替换成「正在读取公开线索…」的加载态 ——
   *    用户只是看完图返回，却看到整页闪一下。所以用 `editPending` 只认「从编辑页回来」
   *    这一种情况，并且走静默刷新。
   *
   * 判断 `id` 是否存在：`onShow` 在 `onLoad` 之前就可能触发，那时还没有 id，
   * 直接请求会打到一个空 id 上。
   */
  onShow() {
    if (!this.data.id || !this.data.editPending) {
      return;
    }
    this.setData({ editPending: false });
    void this.loadDetail({ silent: true });
  },

  /** 编辑自己发布的信息（详情页是用户实际看帖子的地方，入口必须在这里）。 */
  editItem() {
    this.setData({ editPending: true });
    wx.navigateTo({
      url: `/pages/edit/index?id=${encodeURIComponent(this.data.id)}`
    });
  },

  async loadDetail(options?: { silent?: boolean }) {
    // 静默刷新不置 loading，避免整页闪成加载态（见 onShow 的说明）。
    this.setData({ loading: !options?.silent, error: "" });
    try {
      const item = await getItem(this.data.id);
      this.setData({
        item,
        view: {
          id: item.id,
          type: item.type,
          glyph: typeGlyph(item.type),
          typeLabel: typeLabel(item.type),
          statusLabel: statusLabel(item.status),
          statusClass: `status--${item.status}`,
          title: item.title,
          category: item.category,
          location: item.location,
          occurredAt: formatDateTime(item.occurredAt),
          createdAt: formatDateTime(item.createdAt),
          description: item.description,
          claimCount: item.claimCount,
          isOwner: item.isOwner,
          canClaim: !item.isOwner && item.status !== "closed"
        },
        images: item.images.map(resolveAssetUrl),
        /*
         * 地图只在有坐标时才有意义。
         * 没有坐标是老数据的正常情况，此时直接不渲染地图块 ——
         * 显示一张没有标记的空地图比不显示更让人困惑。
         */
        hasCoordinate: isUsableCoordinate(item.latitude, item.longitude),
        /*
         * 地图说明按**真实来源**措辞。
         *
         * 之前这里写死一句「发布者在地图上标出的位置」——
         * 而服务端会因为地点文字可解析而自动补上估算坐标，
         * 那种条目根本不是发布者选的点。对估算坐标说「标出的位置」
         * 是在断言一件我们并不知道的事，会把人指到错的地方。
         */
        ...mapNoteFor(item.coordinateSource, item.location),
        mapMarkers: isUsableCoordinate(item.latitude, item.longitude)
          ? buildMarkers([item]).markers
          : [],
        mapCenter: isUsableCoordinate(item.latitude, item.longitude)
          ? {
              latitude: item.latitude as number,
              longitude: item.longitude as number
            }
          : {
              latitude: CAMPUS_CENTER.latitude as number,
              longitude: CAMPUS_CENTER.longitude as number
            },
        loading: false
      });

      void this.loadMatches();
    } catch (error) {
      this.setData({
        loading: false,
        error: errorMessage(error)
      });
    }
  },

  async loadMatches() {
    this.setData({
      matchesLoading: true,
      matchesError: ""
    });
    try {
      const response: ItemMatchesResponse = await getMatches(this.data.id);
      this.setData({
        matches: response.items,
        matchesLoading: false,
        matchesLabel:
          response.matchMode === "ai" ? "AI 语义线索匹配" : "本地线索匹配",
        matchesAi: response.ai
      });
    } catch (error) {
      this.setData({
        matchesLoading: false,
        matchesError: errorMessage(error)
      });
    }
  },

  previewImage(event: WechatMiniprogram.TouchEvent) {
    const current = String(event.currentTarget.dataset.src);
    if (this.data.images.length === 0) {
      return;
    }
    wx.previewImage({
      current,
      urls: this.data.images
    });
  },

  /** 在微信内置地图里打开这条信息的位置，供用户直接导航。 */
  navigateToItem() {
    const item = this.data.item;
    if (!item || !isUsableCoordinate(item.latitude, item.longitude)) {
      wx.showToast({
        title: "这条信息没有可导航的位置",
        icon: "none"
      });
      return;
    }
    openLocationNavigation({
      latitude: item.latitude,
      longitude: item.longitude,
      name: item.title,
      address: item.location
    });
  },

  toggleClaimForm() {
    this.setData({
      showClaimForm: !this.data.showClaimForm,
      claimError: ""
    });
  },

  onClaimDescriptionInput(event: WechatMiniprogram.Input) {
    this.setData({ claimDescription: event.detail.value });
  },

  onClaimContactInput(event: WechatMiniprogram.Input) {
    this.setData({ claimContact: event.detail.value });
  },

  async submitClaim() {
    if (this.data.claimSubmitting) {
      return;
    }

    const description = this.data.claimDescription.trim();
    const contact = this.data.claimContact.trim();
    if (description.length < 8) {
      this.setData({ claimError: "请补充至少 8 个字的物品特征" });
      return;
    }
    if (contact.length < 3) {
      this.setData({ claimError: "请填写至少 3 个字的联系方式" });
      return;
    }

    this.setData({
      claimSubmitting: true,
      claimError: ""
    });
    try {
      await createClaim(this.data.id, description, contact);
      this.setData({
        claimSubmitting: false,
        showClaimForm: false,
        claimDescription: "",
        claimContact: ""
      });
      wx.showToast({
        title: "申请已提交",
        icon: "success"
      });
      await this.loadDetail();
    } catch (error) {
      this.setData({
        claimSubmitting: false,
        claimError: errorMessage(error)
      });
    }
  },

  goMyRecords() {
    wx.reLaunch({
      url: "/pages/me/index"
    });
  },

  onShareAppMessage() {
    const item = this.data.view;
    return {
      title: item ? `${item.typeLabel}｜${item.title}` : "宝贝回家·沐沐寻物",
      path: `/pages/detail/index?id=${encodeURIComponent(this.data.id)}`
    };
  }
});
