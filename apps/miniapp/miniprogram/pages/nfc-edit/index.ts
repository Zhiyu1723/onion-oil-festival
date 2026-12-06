import type { NfcAssetInput, NfcWritePayload } from "../../types";
import {
  confirmNfcWrite,
  createNfcAsset,
  getNfcAsset,
  getNfcWritePayload,
  updateNfcAsset,
  uploadPickedImage
} from "../../utils/api";
import { CATEGORIES } from "../../utils/catalog";
import { hapticSuccess } from "../../utils/haptics";
import { pickImages, type ImageSource } from "../../utils/image";
import { writeNfcTag } from "../../utils/nfc";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "操作没有完成，请稍后重试";
}

Page({
  data: {
    assetId: "",
    name: "",
    categories: [...CATEGORIES] as string[],
    categoryIndex: 0,
    description: "",
    imagePath: "",
    imageUrl: null as string | null,
    imageDirty: false,
    writeState: "pending" as "pending" | "written",
    writePayload: null as NfcWritePayload | null,
    loading: false,
    saving: false,
    writing: false,
    saved: false,
    focusWrite: false,
    progress: "",
    error: "",
    saveMessage: ""
  },

  onLoad(options: Record<string, string | undefined>) {
    const id = options.id?.trim() ?? "";
    this.setData({ assetId: id, focusWrite: options.write === "1" });
    if (id) {
      void this.loadAsset(id);
    }
  },

  async loadAsset(id: string) {
    this.setData({ loading: true, error: "" });
    try {
      const { asset } = await getNfcAsset(id);
      const categoryIndex = Math.max(0, this.data.categories.indexOf(asset.category));
      this.setData({
        name: asset.name,
        categoryIndex,
        description: asset.description,
        imagePath: asset.imageUrl ?? "",
        imageUrl: asset.imageUrl,
        writeState: asset.writeState,
        saved: true,
        loading: false
      });
      wx.setNavigationBarTitle({ title: "编辑 NFC 物品" });
    } catch (error) {
      this.setData({ loading: false, error: messageOf(error) });
    }
  },

  onNameInput(event: WechatMiniprogram.Input) {
    this.setData({ name: event.detail.value, saved: false });
  },

  onCategoryChange(event: WechatMiniprogram.PickerChange) {
    this.setData({ categoryIndex: Number(event.detail.value), saved: false });
  },

  onDescriptionInput(event: WechatMiniprogram.Input) {
    this.setData({ description: event.detail.value, saved: false });
  },

  async chooseImage(event: WechatMiniprogram.TouchEvent) {
    const source = (event.currentTarget.dataset.source ?? "album") as ImageSource;
    try {
      const paths = await pickImages(1, source);
      if (paths[0]) {
        this.setData({ imagePath: paths[0], imageDirty: true, saved: false });
      }
    } catch (error) {
      wx.showToast({ title: messageOf(error), icon: "none" });
    }
  },

  removeImage() {
    this.setData({ imagePath: "", imageUrl: null, imageDirty: false, saved: false });
  },

  previewImage() {
    if (this.data.imagePath) {
      wx.previewImage({ current: this.data.imagePath, urls: [this.data.imagePath] });
    }
  },

  validate(): NfcAssetInput | null {
    const name = this.data.name.trim();
    const description = this.data.description.trim();
    if (name.length < 2) {
      this.setData({ error: "请填写至少 2 个字的物品名称" });
      return null;
    }
    if (description.length < 4) {
      this.setData({ error: "请填写至少 4 个字的公开辨认特征" });
      return null;
    }
    return {
      name,
      category: this.data.categories[this.data.categoryIndex],
      description,
      imageUrl: this.data.imageUrl
    };
  },

  submitForm(event: WechatMiniprogram.TouchEvent) {
    const shouldWrite = event.currentTarget.dataset.write === "1";
    void this.saveAsset(shouldWrite);
  },

  async saveAsset(shouldWrite = false): Promise<boolean> {
    if (this.data.saving || this.data.writing) {
      return false;
    }
    const input = this.validate();
    if (!input) {
      return false;
    }
    this.setData({ saving: true, error: "", saveMessage: "", progress: "正在保存物品资料…" });
    try {
      if (this.data.imageDirty && this.data.imagePath) {
        this.setData({ progress: "正在上传物品图片…" });
        input.imageUrl = await uploadPickedImage(this.data.imagePath);
      }

      let assetId = this.data.assetId;
      if (assetId) {
        await updateNfcAsset(assetId, input);
      } else {
        const created = await createNfcAsset(input);
        assetId = created.asset.id;
        this.setData({ writePayload: created.writePayload });
      }
      this.setData({
        assetId,
        imageUrl: input.imageUrl,
        imagePath: input.imageUrl ?? "",
        imageDirty: false,
        saving: false,
        saved: true,
        progress: "",
        saveMessage: "物品资料已保存。修改资料不需要重写标签。"
      });
      if (shouldWrite) {
        return await this.writeTag();
      }
      hapticSuccess();
      wx.showToast({ title: "物品已保存", icon: "success" });
      return true;
    } catch (error) {
      this.setData({ saving: false, progress: "", error: messageOf(error) });
      return false;
    }
  },

  async writeTag(): Promise<boolean> {
    if (!this.data.saved) {
      return await this.saveAsset(true);
    }
    if (this.data.writing || !this.data.assetId) {
      return false;
    }
    this.setData({ writing: true, error: "", progress: "正在准备 NFC 写入内容…" });
    try {
      const payload = await getNfcWritePayload(this.data.assetId, true);
      this.setData({ writePayload: payload });
      if (!payload.scheme) {
        throw new Error(
          payload.configuration?.message ??
            "服务端尚未配置 WX_NFC_MODEL_ID，暂时不能写入可启动小程序的标签"
        );
      }

      this.setData({ progress: "请将空白 NDEF 标签贴近手机背部，写入前请勿移开" });
      await writeNfcTag({ scheme: payload.scheme, aarPackage: payload.aarPackage });
      this.setData({ progress: "写入成功，正在确认标签状态…" });
      await confirmNfcWrite(this.data.assetId, payload.token);
      this.setData({ writing: false, writeState: "written", progress: "", saveMessage: "NFC 标签已写入。可以用另一部手机打开小程序，在「NFC」页点「读取一张标签」测试。" });
      hapticSuccess();
      wx.showToast({ title: "标签写入成功", icon: "success" });
      return true;
    } catch (error) {
      this.setData({ writing: false, progress: "", error: messageOf(error) });
      return false;
    }
  },

  async previewTag() {
    if (!this.data.assetId) {
      this.setData({ error: "请先保存物品，再预览拾获者页面" });
      return;
    }
    try {
      const payload = await getNfcWritePayload(this.data.assetId);
      wx.navigateTo({
        url: `/pages/publish/index?nfc=${encodeURIComponent(payload.token)}&preview=1`
      });
    } catch (error) {
      wx.showToast({ title: messageOf(error), icon: "none" });
    }
  }
});
