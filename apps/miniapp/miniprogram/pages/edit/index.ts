import { resolveAssetUrl } from "../../config";
import type { ItemType } from "../../types";
import { getItem, updateItem, uploadPickedImage } from "../../utils/api";
import {
  CATEGORIES,
  dateValueOf,
  timeValueOf
} from "../../utils/catalog";
import { pickImages, type ImageSource } from "../../utils/image";
import { LocationCancelledError, pickLocation } from "../../utils/location";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "保存没有完成，请稍后再试";
}

Page({
  data: {
    itemId: "",
    loading: true,
    loadError: "",

    type: "lost" as ItemType,
    title: "",
    categoryIndex: 0,
    categories: [...CATEGORIES],
    location: "",
    /**
     * 编辑页的坐标。
     *
     * 回填规则值得注意：**只在条目本来就有坐标时才回填**。
     * 老数据（迁移前发布的）没有坐标，此时保持 null ——
     * 若在这里凭空生成一个坐标，就等于把「不知道」变成了「就在这里」。
     */
    latitude: null as number | null,
    longitude: null as number | null,
    pickedAddress: "",
    locating: false,
    occurredDate: "",
    occurredTime: "",
    description: "",
    contactOwner: "",

    /** 直接提交给服务端使用的图片地址。 */
    images: [] as string[],
    /** 用于 <image src> 展示的完整地址，与 images 一一对应。 */
    imagePreviews: [] as string[],
    maxImages: 3,

    submitting: false,
    error: "",
    progress: ""
  },

  onLoad(query: Record<string, string | undefined>) {
    const itemId = String(query.id ?? "");
    if (!itemId) {
      this.setData({ loading: false, loadError: "缺少信息编号" });
      return;
    }
    this.setData({ itemId });
    void this.loadItem(itemId);
  },

  async loadItem(itemId: string) {
    this.setData({ loading: true, loadError: "" });
    try {
      const item = await getItem(itemId);
      if (!item.isOwner) {
        this.setData({
          loading: false,
          loadError: "只有发布者可以编辑这条信息"
        });
        return;
      }

      const categoryIndex = CATEGORIES.indexOf(
        item.category as (typeof CATEGORIES)[number]
      );
      this.setData({
        loading: false,
        type: item.type,
        title: item.title,
        categoryIndex: categoryIndex >= 0 ? categoryIndex : CATEGORIES.length - 1,
        location: item.location,
        // 老数据没有坐标时保持 null，不凭空生成 ——
        // 那会把「不知道位置」谎报成「就在这里」。
        latitude: item.latitude ?? null,
        longitude: item.longitude ?? null,
        pickedAddress: "",
        occurredDate: dateValueOf(item.occurredAt),
        occurredTime: timeValueOf(item.occurredAt),
        description: item.description,
        contactOwner: item.ownerContact ?? "",
        images: item.images,
        imagePreviews: item.images.map((url) => resolveAssetUrl(url))
      });
    } catch (error) {
      this.setData({ loading: false, loadError: errorMessage(error) });
    }
  },

  selectType(event: WechatMiniprogram.TouchEvent) {
    const type = event.currentTarget.dataset.type as ItemType;
    if (type === "lost" || type === "found") {
      this.setData({ type });
    }
  },

  onTitleInput(event: WechatMiniprogram.Input) {
    this.setData({ title: event.detail.value });
  },

  onCategoryChange(event: WechatMiniprogram.PickerChange) {
    this.setData({ categoryIndex: Number(event.detail.value) });
  },

  onLocationInput(event: WechatMiniprogram.Input) {
    // 与发布页同理：地名改了，旧坐标就失效了。
    this.setData({
      location: event.detail.value,
      latitude: null,
      longitude: null,
      pickedAddress: ""
    });
  },

  async chooseOnMap() {
    if (this.data.locating) {
      return;
    }
    this.setData({ locating: true });

    try {
      const picked = await pickLocation();
      const name = picked.name.trim();
      const shouldFillName =
        this.data.location.trim().length === 0 ||
        this.data.location.trim() === this.data.pickedAddress;

      this.setData({
        locating: false,
        latitude: picked.latitude,
        longitude: picked.longitude,
        pickedAddress: name || picked.address,
        location: shouldFillName && name ? name : this.data.location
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

  clearLocation() {
    this.setData({
      latitude: null,
      longitude: null,
      pickedAddress: ""
    });
  },

  onDateChange(event: WechatMiniprogram.PickerChange) {
    this.setData({ occurredDate: String(event.detail.value) });
  },

  onTimeChange(event: WechatMiniprogram.PickerChange) {
    this.setData({ occurredTime: String(event.detail.value) });
  },

  onDescriptionInput(event: WechatMiniprogram.Input) {
    this.setData({ description: event.detail.value });
  },

  onContactInput(event: WechatMiniprogram.Input) {
    this.setData({ contactOwner: event.detail.value });
  },

  async addImages(event: WechatMiniprogram.TouchEvent) {
    const remaining = this.data.maxImages - this.data.images.length;
    if (remaining <= 0) {
      return;
    }

    const source = (event.currentTarget.dataset.source ??
      "album") as ImageSource;
    try {
      const paths = await pickImages(remaining, source);
      if (paths.length === 0) {
        return;
      }

      wx.showLoading({ title: "正在上传…" });
      const added: string[] = [];
      for (const path of paths) {
        const url = await uploadPickedImage(path);
        added.push(url);
      }
      wx.hideLoading();

      const images = [...this.data.images, ...added].slice(
        0,
        this.data.maxImages
      );
      this.setData({
        images,
        imagePreviews: images.map((url) => resolveAssetUrl(url))
      });
    } catch (error) {
      wx.hideLoading();
      wx.showToast({ title: errorMessage(error), icon: "none" });
    }
  },

  removeImage(event: WechatMiniprogram.TouchEvent) {
    const index = Number(event.currentTarget.dataset.index);
    const images = this.data.images.filter(
      (_image, currentIndex) => currentIndex !== index
    );
    this.setData({
      images,
      imagePreviews: images.map((url) => resolveAssetUrl(url))
    });
  },

  previewImage(event: WechatMiniprogram.TouchEvent) {
    const current = String(event.currentTarget.dataset.src);
    wx.previewImage({
      current,
      urls: this.data.imagePreviews
    });
  },

  async submit() {
    if (this.data.submitting) {
      return;
    }

    const title = this.data.title.trim();
    const location = this.data.location.trim();
    const description = this.data.description.trim();
    const contactOwner = this.data.contactOwner.trim();

    if (title.length < 2) {
      this.setData({ error: "请填写至少 2 个字的物品名称" });
      return;
    }
    if (location.length < 2) {
      this.setData({ error: "请填写遗失或拾获地点" });
      return;
    }
    if (description.length < 8) {
      this.setData({ error: "请补充至少 8 个字的公开物品特征" });
      return;
    }
    if (contactOwner.length < 3) {
      this.setData({ error: "请填写至少 3 个字的联系方式" });
      return;
    }

    const occurredAt = new Date(
      `${this.data.occurredDate}T${this.data.occurredTime}:00`
    );
    if (Number.isNaN(occurredAt.getTime())) {
      this.setData({ error: "遗失或拾获时间格式不正确" });
      return;
    }

    this.setData({ submitting: true, error: "", progress: "正在保存…" });
    const itemId = this.data.itemId;
    try {
      await updateItem(itemId, {
        type: this.data.type,
        title,
        category: this.data.categories[this.data.categoryIndex],
        location,
        occurredAt: occurredAt.toISOString(),
        description,
        contactOwner,
        imageUrls: this.data.images,
        latitude: this.data.latitude,
        longitude: this.data.longitude
      });

      wx.showToast({ title: "修改已保存", icon: "success" });
      setTimeout(() => {
        wx.navigateBack({
          fail() {
            wx.redirectTo({
              url: `/pages/detail/index?id=${encodeURIComponent(itemId)}`
            });
          }
        });
      }, 450);
    } catch (error) {
      this.setData({
        submitting: false,
        progress: "",
        error: errorMessage(error)
      });
    }
  }
});
