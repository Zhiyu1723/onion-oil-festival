import type { ItemType } from "../../types";
import { createItem, uploadPickedImage } from "../../utils/api";
import {
  CATEGORIES,
  currentTimeValue,
  todayDateValue
} from "../../utils/catalog";
import { pickImages, type ImageSource } from "../../utils/image";
import { hapticSuccess } from "../../utils/haptics";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "发布没有完成，请稍后再试";
}

Page({
  data: {
    type: "lost" as ItemType,
    title: "",
    categoryIndex: 0,
    categories: [...CATEGORIES],
    location: "",
    occurredDate: todayDateValue(),
    occurredTime: currentTimeValue(),
    description: "",
    contactOwner: "",
    images: [] as string[],
    maxImages: 3,
    submitting: false,
    error: "",
    progress: ""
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
    this.setData({ location: event.detail.value });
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
      if (paths.length > 0) {
        this.setData({
          images: [...this.data.images, ...paths].slice(
            0,
            this.data.maxImages
          )
        });
      }
    } catch (error) {
      wx.showToast({
        title: errorMessage(error),
        icon: "none"
      });
    }
  },

  removeImage(event: WechatMiniprogram.TouchEvent) {
    const index = Number(event.currentTarget.dataset.index);
    const images = this.data.images.filter(
      (_image, currentIndex) => currentIndex !== index
    );
    this.setData({ images });
  },

  previewImage(event: WechatMiniprogram.TouchEvent) {
    const current = String(event.currentTarget.dataset.src);
    wx.previewImage({
      current,
      urls: this.data.images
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

    this.setData({ submitting: true, error: "", progress: "正在准备图片…" });
    try {
      const imageUrls: string[] = [];
      for (let index = 0; index < this.data.images.length; index += 1) {
        this.setData({
          progress: `正在上传图片 ${index + 1}/${this.data.images.length}`
        });
        const url = await uploadPickedImage(this.data.images[index]);
        imageUrls.push(url);
      }

      this.setData({ progress: "正在发布公开信息…" });
      const item = await createItem({
        type: this.data.type,
        title,
        category: this.data.categories[this.data.categoryIndex],
        location,
        occurredAt: occurredAt.toISOString(),
        description,
        contactOwner,
        imageUrls
      });

      this.setData({ progress: "发布完成" });
      // 发布是整个流程里最有分量的一步，也是唯一一个用户「等了一会儿」的动作，
      // 先用触觉确认它落地，再让 toast 做视觉确认。顺序刻意如此：震动没有渲染
      // 开销，能在 toast 出现之前就先到。
      hapticSuccess();
      wx.showToast({
        title: "信息已发布",
        icon: "success"
      });
      setTimeout(() => {
        wx.redirectTo({
          url: `/pages/detail/index?id=${encodeURIComponent(item.id)}`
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
