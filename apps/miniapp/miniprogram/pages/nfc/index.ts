import type {
  NfcAssetStatus,
  NfcAssetWithFound,
  NfcConfiguration,
  NfcFoundItem
} from "../../types";
import {
  deleteNfcAsset,
  getNfcAssets,
  getNfcWritePayload,
  setNfcAssetStatus
} from "../../utils/api";
import { formatDateTime, statusLabel } from "../../utils/catalog";
import { hapticDestructive, hapticSuccess } from "../../utils/haptics";
import { scanNfcTag } from "../../utils/nfc";

interface FoundView extends NfcFoundItem {
  createdAtLabel: string;
  statusLabel: string;
}

interface AssetView extends NfcAssetWithFound {
  statusText: string;
  writeText: string;
  lastWrittenLabel: string;
  foundViews: FoundView[];
}

const STATUS_TEXT: Record<NfcAssetStatus, string> = {
  active: "使用中",
  lost: "已丢失",
  found: "有招领",
  returned: "已找回"
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "操作没有完成，请稍后重试";
}

function assetView(asset: NfcAssetWithFound): AssetView {
  return {
    ...asset,
    statusText: STATUS_TEXT[asset.status],
    writeText:
      asset.writeState === "written"
        ? "标签已写入"
        : asset.hasLaunchScheme
          ? "待写入标签"
          : "待配置并写入",
    lastWrittenLabel: asset.lastWrittenAt ? formatDateTime(asset.lastWrittenAt) : "",
    foundViews: asset.foundItems.map((item) => ({
      ...item,
      statusLabel: statusLabel(item.status),
      createdAtLabel: formatDateTime(item.createdAt)
    }))
  };
}

Page({
  data: {
    loading: true,
    refreshing: false,
    error: "",
    assets: [] as AssetView[],
    configuration: {
      configured: false,
      message: "正在读取 NFC 配置…"
    } as NfcConfiguration,
    scanning: false,
    busyId: ""
  },

  onShow() {
    void this.loadAssets();
  },

  onPullDownRefresh() {
    void this.loadAssets(true);
  },

  async loadAssets(fromPullDown = false) {
    this.setData({ loading: !fromPullDown, refreshing: fromPullDown, error: "" });
    try {
      const response = await getNfcAssets();
      this.setData({
        assets: response.assets.map(assetView),
        configuration: response.configuration,
        loading: false,
        refreshing: false
      });
    } catch (error) {
      this.setData({ loading: false, refreshing: false, error: messageOf(error) });
    } finally {
      if (fromPullDown) {
        wx.stopPullDownRefresh();
      }
    }
  },

  goCreate() {
    wx.navigateTo({ url: "/pages/nfc-edit/index" });
  },

  editAsset(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id);
    wx.navigateTo({ url: `/pages/nfc-edit/index?id=${encodeURIComponent(id)}` });
  },

  writeAsset(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id);
    wx.navigateTo({
      url: `/pages/nfc-edit/index?id=${encodeURIComponent(id)}&write=1`
    });
  },

  async scanTag() {
    if (this.data.scanning) {
      return;
    }
    this.setData({ scanning: true });
    try {
      /*
       * 读卡得到的只是**凭证（物品 id）** —— 标签里就存了这一个值。
       *
       * 物品信息要拿凭证去服务端查，所以这里只把凭证传下去；发布页会在
       * 显示前查出「捡到的是什么」。标签本体不存物品名，物主改了名字也
       * 不用重写标签，读到的永远是最新信息。
       */
      const content = await scanNfcTag();
      wx.navigateTo({
        url: `/pages/publish/index?nfc=${encodeURIComponent(content.token)}`
      });
    } catch (error) {
      wx.showToast({ title: messageOf(error), icon: "none", duration: 2800 });
    } finally {
      this.setData({ scanning: false });
    }
  },

  async previewTag(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id);
    this.setData({ busyId: id });
    try {
      const payload = await getNfcWritePayload(id);
      wx.navigateTo({
        url: `/pages/publish/index?nfc=${encodeURIComponent(payload.token)}&preview=1`
      });
    } catch (error) {
      wx.showToast({ title: messageOf(error), icon: "none" });
    } finally {
      this.setData({ busyId: "" });
    }
  },

  openFound(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id);
    wx.navigateTo({ url: `/pages/detail/index?id=${encodeURIComponent(id)}` });
  },

  changeStatus(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id);
    const status = event.currentTarget.dataset.status as NfcAssetStatus;
    const actions: Array<{ label: string; value: "active" | "lost" | "returned" }> = [];
    if (status !== "active") {
      actions.push({ label: "恢复为使用中", value: "active" });
    }
    if (status !== "lost") {
      actions.push({ label: "标记为已丢失", value: "lost" });
    }
    if (status !== "returned") {
      actions.push({ label: "标记为已找回", value: "returned" });
    }
    wx.showActionSheet({
      itemList: actions.map((action) => action.label),
      success: (result) => {
        const action = actions[result.tapIndex];
        if (action) {
          void this.saveStatus(id, action.value);
        }
      }
    });
  },

  async saveStatus(
    id: string,
    status: "active" | "lost" | "returned"
  ) {
    this.setData({ busyId: id });
    try {
      await setNfcAssetStatus(id, status);
      hapticSuccess();
      wx.showToast({ title: "状态已更新", icon: "success" });
      await this.loadAssets();
    } catch (error) {
      wx.showToast({ title: messageOf(error), icon: "none" });
    } finally {
      this.setData({ busyId: "" });
    }
  },

  removeAsset(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id);
    wx.showModal({
      title: "解绑这个 NFC 物品？",
      content: "旧标签会立即失效。已发布的公开招领信息会保留，但不再关联这个物品。",
      confirmText: "解绑",
      confirmColor: "#953b34",
      success: (result) => {
        if (result.confirm) {
          void this.confirmRemove(id);
        }
      }
    });
  },

  async confirmRemove(id: string) {
    this.setData({ busyId: id });
    try {
      await deleteNfcAsset(id);
      hapticDestructive();
      wx.showToast({ title: "标签已解绑", icon: "success" });
      await this.loadAssets();
    } catch (error) {
      wx.showToast({ title: messageOf(error), icon: "none" });
    } finally {
      this.setData({ busyId: "" });
    }
  }
});
