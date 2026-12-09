import type { NfcAssetStatus, NfcAssetWithFound, NfcFoundItem } from "../../types";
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
  /**
   * 卡片底部那一排图标动作。
   *
   * 放在视图模型里而不是写死在 wxml：文案（「写入标签」/「重写标签」）依赖
   * `writeState`，写死在模板里就得在 wxml 里塞三元表达式，一多就看不清。
   *
   * `icon` 直接给出**图标类名**（`icon-edit-ink` 这样的完整名字），
   * 不让 wxml 去拼 `asset-action__icon--{{key}}`：
   * key 是业务语义（`write`），图标名是另一套命名（`rewrite` / `pencil`），
   * 拼字符串会悄悄拼出一个不存在的类 —— 而且**不会报错**，只是图标空白。
   */
  actions: Array<{ key: string; label: string; icon: string }>;
}

const STATUS_TEXT: Record<NfcAssetStatus, string> = {
  active: "使用中",
  lost: "已丢失",
  found: "有招领",
  returned: "已找回"
};

/**
 * 把数据集伪造成一个 TouchEvent。
 *
 * 图标动作统一走一个分发器（便于 wxml 里用 wx:for 渲染），但底下的
 * `writeAsset` / `changeStatus` 等各自从 `event.currentTarget.dataset` 取参，
 * 不该为了这次改版把它们全部改签名 —— 那样会动到已有逻辑。
 */
function syntheticEvent(dataset: Record<string, string>): WechatMiniprogram.TouchEvent {
  return { currentTarget: { dataset } } as unknown as WechatMiniprogram.TouchEvent;
}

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
    actions: [
      { key: "edit", label: "编辑", icon: "icon-edit-ink" },
      {
        key: "write",
        label: asset.writeState === "written" ? "重写" : "写入",
        icon: "icon-rewrite-ink"
      },
      { key: "status", label: "状态", icon: "icon-status-ink" },
      { key: "preview", label: "预览", icon: "icon-preview-ink" },
      /*
       * 解绑用危险色：它是这一排里唯一不可逆的动作。
       * 颜色不能靠 `currentColor`（图标是背景图），所以直接换成 danger 色版。
       */
      { key: "unbind", label: "解绑", icon: "icon-unbind-danger" }
    ],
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

  /**
   * 卡片底部那一排图标动作的统一入口。
   *
   * 只做转发，不复制各自逻辑：写入要走写卡流程、状态要弹选择器、
   * 解绑要二次确认，这些都是已有方法已经处理好的事情。
   */
  handleAssetAction(event: WechatMiniprogram.TouchEvent) {
    const { id, action, status } = event.currentTarget.dataset as {
      id: string;
      action: string;
      status: string;
    };
    const forwarded = syntheticEvent({ id, status });

    switch (action) {
      case "edit":
        this.editAsset(forwarded);
        return;
      case "write":
        this.writeAsset(forwarded);
        return;
      case "status":
        this.changeStatus(forwarded);
        return;
      case "preview":
        void this.previewTag(forwarded);
        return;
      case "unbind":
        this.removeAsset(forwarded);
        return;
      default:
        // 未知动作不静默吞掉：新增动作时忘了接分发器会在这里暴露。
        wx.showToast({ title: "这个操作暂不可用", icon: "none" });
    }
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
