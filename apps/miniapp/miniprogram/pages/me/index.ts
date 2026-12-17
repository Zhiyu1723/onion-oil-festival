import type {
  Claim,
  ItemStatus,
  MyClaim,
  OwnerItem
} from "../../types";
import {
  checkApiHealth,
  closeItem,
  currentUserId,
  deleteItem,
  getMyClaims,
  getMyItems,
  markClaimContacted
} from "../../utils/api";
import {
  claimStatusLabel,
  formatDateTime,
  statusLabel,
  typeLabel
} from "../../utils/catalog";
import { hapticDestructive, hapticSuccess } from "../../utils/haptics";
import {
  buildOwnerList,
  type OwnerListEntry
} from "../../utils/owner-list";

interface ClaimView extends Claim {
  statusLabel: string;
  createdAtLabel: string;
}

interface OwnerItemView extends OwnerItem {
  typeLabel: string;
  statusLabel: string;
  createdAtLabel: string;
  claimViews: ClaimView[];
}

interface MyClaimView extends MyClaim {
  typeLabel: string;
  statusLabel: string;
  itemStatusLabel: string;
  createdAtLabel: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "记录暂时没有加载完成，请稍后再试";
}

function ownerItemView(item: OwnerItem): OwnerItemView {
  return {
    ...item,
    typeLabel: typeLabel(item.type),
    statusLabel: statusLabel(item.status),
    createdAtLabel: formatDateTime(item.createdAt),
    claimViews: item.claims.map((claim) => ({
      ...claim,
      statusLabel: claimStatusLabel(claim.status),
      createdAtLabel: formatDateTime(claim.createdAt)
    }))
  };
}

function myClaimView(claim: MyClaim): MyClaimView {
  return {
    ...claim,
    typeLabel: typeLabel(claim.itemType),
    statusLabel: claimStatusLabel(claim.status),
    itemStatusLabel: statusLabel(claim.itemStatus as ItemStatus),
    createdAtLabel: formatDateTime(claim.createdAt)
  };
}

Page({
  data: {
    activeTab: "items" as "items" | "claims",
    loading: true,
    error: "",
    ownerItems: [] as OwnerItemView[],
    /** 列表里的实际渲染项：进行中条目、已关闭折叠栏（展开时还包括已关闭条目）。 */
    ownerList: [] as OwnerListEntry<OwnerItemView>[],
    /** 已关闭条目是否展开。默认收起，用户点折叠栏后才展开。 */
    showClosed: false,
    myClaims: [] as MyClaimView[],
    userLabel: currentUserId().slice(-8).toUpperCase(),
    receivedCount: 0,
    // 真机排查用：手机上连不上时，最需要知道的就是「试了哪个地址」。
    apiUrl: "",
    apiOk: false,
    apiDetail: ""
  },

  onShow() {
    void this.loadRecords();
    void this.checkConnection();
  },

  /** 主动测一次连通性，把请求的完整地址展示出来。 */
  async checkConnection() {
    this.setData({ apiDetail: "正在检测…" });
    const health = await checkApiHealth();
    this.setData({
      apiUrl: health.url,
      apiOk: health.ok,
      apiDetail: health.detail
    });
  },

  onCopyApiUrl() {
    if (!this.data.apiUrl) {
      return;
    }
    wx.setClipboardData({
      data: this.data.apiUrl,
      success() {
        wx.showToast({ title: "地址已复制", icon: "none" });
      }
    });
  },

  onPullDownRefresh() {
    void this.loadRecords(true);
  },

  async loadRecords(fromPullDown = false) {
    this.setData({ loading: true, error: "" });
    try {
      const [itemsResponse, claimsResponse] = await Promise.all([
        getMyItems(),
        getMyClaims()
      ]);
      const ownerItems = itemsResponse.items.map(ownerItemView);
      this.setData({
        ownerItems,
        ownerList: buildOwnerList(ownerItems, this.data.showClosed),
        myClaims: claimsResponse.claims.map(myClaimView),
        receivedCount: ownerItems.reduce(
          (total, item) => total + item.claims.length,
          0
        ),
        loading: false
      });
    } catch (error) {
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

  switchTab(event: WechatMiniprogram.TouchEvent) {
    const tab = event.currentTarget.dataset.tab as "items" | "claims";
    this.setData({ activeTab: tab });
  },

  /** 展开/收起「已关闭」分组。 */
  toggleClosed() {
    const showClosed = !this.data.showClosed;
    this.setData({
      showClosed,
      ownerList: buildOwnerList(this.data.ownerItems, showClosed)
    });
  },

  openItem(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id);
    wx.navigateTo({
      url: `/pages/detail/index?id=${encodeURIComponent(id)}`
    });
  },

  async markContacted(event: WechatMiniprogram.TouchEvent) {
    const claimId = String(event.currentTarget.dataset.claimId);
    try {
      await markClaimContacted(claimId);
      wx.showToast({ title: "已标记联系", icon: "success" });
      await this.loadRecords();
    } catch (error) {
      wx.showToast({ title: errorMessage(error), icon: "none" });
    }
  },

  closeItem(event: WechatMiniprogram.TouchEvent) {
    const itemId = String(event.currentTarget.dataset.itemId);
    wx.showModal({
      title: "关闭这条信息？",
      content: "关闭后，这条信息将不再出现在公开检索结果中。",
      confirmText: "关闭信息",
      confirmColor: "#953b34",
      success: (result) => {
        if (result.confirm) {
          void this.confirmCloseItem(itemId);
        }
      }
    });
  },

  async confirmCloseItem(itemId: string) {
    try {
      await closeItem(itemId);
      // 关闭是可逆的（还能重新发布），所以只给「完成」级触觉，不给破坏性级。
      hapticSuccess();
      wx.showToast({ title: "信息已关闭", icon: "success" });
      await this.loadRecords();
    } catch (error) {
      wx.showToast({ title: errorMessage(error), icon: "none" });
    }
  },

  editItem(event: WechatMiniprogram.TouchEvent) {
    const itemId = String(event.currentTarget.dataset.itemId);
    wx.navigateTo({
      url: `/pages/edit/index?id=${encodeURIComponent(itemId)}`
    });
  },

  deleteItem(event: WechatMiniprogram.TouchEvent) {
    const itemId = String(event.currentTarget.dataset.itemId);
    wx.showModal({
      title: "删除这条信息？",
      content: "删除后无法恢复，已收到的联系申请也会一起清除。",
      confirmText: "删除",
      confirmColor: "#953b34",
      success: (result) => {
        if (result.confirm) {
          void this.confirmDeleteItem(itemId);
        }
      }
    });
  },

  async confirmDeleteItem(itemId: string) {
    try {
      await deleteItem(itemId);
      // 删除不可撤销，用更重的触觉：手指要在视觉确认之前先感到「这次不一样」。
      hapticDestructive();
      wx.showToast({ title: "信息已删除", icon: "success" });
      await this.loadRecords();
    } catch (error) {
      wx.showToast({ title: errorMessage(error), icon: "none" });
    }
  },

  goPublish() {
    wx.reLaunch({
      url: "/pages/publish/index"
    });
  }
});
