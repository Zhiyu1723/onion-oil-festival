import type {
  Claim,
  ItemStatus,
  MyClaim,
  OwnerItem
} from "../../types";
import {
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
    myClaims: [] as MyClaimView[],
    userLabel: currentUserId().slice(-8).toUpperCase(),
    receivedCount: 0
  },

  onShow() {
    void this.loadRecords();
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
