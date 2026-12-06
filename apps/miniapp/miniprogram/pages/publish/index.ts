import type { ItemType, NfcAsset } from "../../types";
import {
  createItem,
  resolveNfcAsset,
  uploadPickedImage
} from "../../utils/api";
import {
  CATEGORIES,
  currentTimeValue,
  todayDateValue
} from "../../utils/catalog";
import { pickImages, type ImageSource } from "../../utils/image";
import { hapticSuccess } from "../../utils/haptics";
import { LocationCancelledError, pickLocation } from "../../utils/location";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "发布没有完成，请稍后再试";
}

Page({
  data: {
    type: "lost" as ItemType,
    nfcToken: "",
    nfcAsset: null as NfcAsset | null,
    nfcLoading: false,
    nfcPreview: false,
    title: "",
    categoryIndex: 0,
    categories: [...CATEGORIES] as string[],
    location: "",
    /**
     * 地图选点得到的坐标。
     *
     * `null` 表示「没有标位置」—— 这是**正常状态**，不是错误。
     * 服务端把「只给一半坐标」判为错误，所以提交时必须显式传 null，
     * 不能省略字段。
     */
    latitude: null as number | null,
    longitude: null as number | null,
    /** 选点得到的详细地址，用于展示「位置已标记」的确认文案。 */
    pickedAddress: "",
    locating: false,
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

  onLoad(options: Record<string, string | undefined>) {
    const token = options.nfc?.trim() ?? "";
    const scheme = options.scheme?.trim() ?? "";
    if (!token && !scheme) {
      return;
    }
    this.setData({
      type: "found",
      nfcToken: token,
      nfcLoading: true,
      nfcPreview: options.preview === "1",
      error: ""
    });
    void resolveNfcAsset({ token: token || undefined, scheme: scheme || undefined })
      .then(({ asset, tagToken }) => {
        const categoryIndex = Math.max(0, this.data.categories.indexOf(asset.category));
        this.setData({
          nfcAsset: asset,
          nfcToken: tagToken,
          title: asset.name,
          categoryIndex,
          nfcLoading: false
        });
        wx.setNavigationBarTitle({ title: "NFC 拾获招领" });
      })
      .catch((error: unknown) => {
        this.setData({ nfcLoading: false, error: errorMessage(error) });
      });
  },

  selectType(event: WechatMiniprogram.TouchEvent) {
    // NFC 入口的语义固定为“我拾到了”，不能切成寻物后绕过关联规则。
    if (this.data.nfcToken || this.data.nfcAsset || this.data.nfcLoading) {
      return;
    }
    const type = event.currentTarget.dataset.type as ItemType;
    if (type === "lost" || type === "found") {
      this.setData({ type });
    }
  },

  onTitleInput(event: WechatMiniprogram.Input) {
    if (!this.data.nfcAsset) {
      this.setData({ title: event.detail.value });
    }
  },

  onCategoryChange(event: WechatMiniprogram.PickerChange) {
    if (!this.data.nfcAsset) {
      this.setData({ categoryIndex: Number(event.detail.value) });
    }
  },

  onLocationInput(event: WechatMiniprogram.Input) {
    // 手打地名时把坐标清掉：用户改了地点，之前的坐标就对不上了。
    // 保留旧坐标会造成「地点写着 A、地图上标着 B」的矛盾状态。
    this.setData({
      location: event.detail.value,
      latitude: null,
      longitude: null,
      pickedAddress: ""
    });
  },

  /**
   * 在地图上选点。
   *
   * 选点会**回填地名**到 `location`，因为 `wx.chooseLocation` 返回的
   * `name` 比用户手打的准确得多（通常是「清华大学第六教学楼」这类全称）。
   * 但只在用户没填过、或明确要覆盖时才回填，避免把用户仔细写的位置描述
   * （如「A 座二层自习区」）冲掉 —— 后者对找东西的人更有用。
   */
  async chooseOnMap() {
    if (this.data.locating) {
      return;
    }
    this.setData({ locating: true });

    try {
      const picked = await pickLocation();
      const name = picked.name.trim();

      // 只有当 location 还是空的、或它正好等于上一次选点回填的名字时才覆盖。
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
      // 用户主动取消不该报错。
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

    if (this.data.nfcLoading) {
      this.setData({ error: "正在读取 NFC 物品，请稍候" });
      return;
    }
    if ((this.data.nfcToken || this.data.nfcAsset) && !this.data.nfcAsset) {
      this.setData({ error: "NFC 物品尚未识别成功，请重新读取标签或返回后重试" });
      return;
    }
    if (this.data.nfcPreview) {
      this.setData({ error: "这是物主预览模式。请用另一微信账号读取标签后发布测试招领。" });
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
        imageUrls,
        // 显式传 null 而不是省略：服务端把「只给一个坐标」判成错误，
        // 而「两个都是 null」才是「我没标位置」。
        latitude: this.data.latitude,
        longitude: this.data.longitude,
        ...(this.data.nfcAsset ? { nfcToken: this.data.nfcToken } : {})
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
