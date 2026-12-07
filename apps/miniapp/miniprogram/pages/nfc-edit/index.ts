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
import {
  estimateNdefMessageBytes,
  NTAG213_CAPACITY_BYTES,
  writeNfcTag
} from "../../utils/nfc";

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
    /** 即将写入标签的正文，原样展示给物主核对（他要看清标签上会印什么字）。 */
    tagText: "",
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

  /**
   * 取一次「将要写入标签的内容」，用于在页面上展示给物主核对。
   *
   * 内容就是凭证本身，由**服务端**生成（凭证的格式与合法性只有一处定义，
   * 避免小程序与服务端各写一份而慢慢跑偏）。拿不到时只是不显示预览，
   * 不影响保存与写卡。
   */
  async refreshTagText() {
    if (!this.data.assetId) {
      return;
    }
    try {
      const payload = await getNfcWritePayload(this.data.assetId);
      this.setData({ tagText: payload.text });
    } catch {
      // 预览不是关键路径，静默失败。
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
      void this.refreshTagText();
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
        // 名称/类别可能刚改过，标签正文要跟着变（正文由服务端按当前资料生成）。
        this.setData({ saved: true });
        void this.refreshTagText();
      } else {
        const created = await createNfcAsset(input);
        assetId = created.asset.id;
        this.setData({
          writePayload: created.writePayload,
          tagText: created.writePayload.text
        });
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
      this.setData({ writePayload: payload, tagText: payload.text });
      /*
       * 服务端总会返回可写正文（与是否配置官方 NFC 能力无关），所以这个分支
       * 正常情况下不会走到 —— 保留它是为了挡住「服务端改版前后取到的旧响应」，
       * 那种情况下没有内容可写，报错比写出一个空标签好。
       */
      if (!payload.text) {
        throw new Error(
          payload.configuration?.message ??
            "服务端没有返回可写入的内容，请返回列表重新进入本页再试"
        );
      }

      // 先把要写入的字节数显示出来：NTAG213 只有 137 字节，容量不足是写入失败
      // 最常见也最容易被忽略的原因，用户可以直接和自己的标签参数核对。
      const sizeBytes = estimateNdefMessageBytes({
        text: payload.text,
        aarPackage: payload.aarPackage
      });
      const capacityNote =
        sizeBytes > NTAG213_CAPACITY_BYTES
          ? `，已超过 NTAG213 的 ${NTAG213_CAPACITY_BYTES} 字节容量，建议换 NTAG215/216`
          : "";
      this.setData({
        progress: `请将空白 NDEF 标签贴近手机背部，本条数据约 ${sizeBytes} 字节${capacityNote}`
      });
      await writeNfcTag({ text: payload.text, aarPackage: payload.aarPackage });
      this.setData({ progress: "写入成功，正在确认标签状态…" });
      await confirmNfcWrite(this.data.assetId, payload.token);
      this.setData({ writing: false, writeState: "written", progress: "", saveMessage: "NFC 标签已写入，可以用另一部手机测试碰一碰。" });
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
