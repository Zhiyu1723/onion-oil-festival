/**
 * 自定义顶部导航栏。
 *
 * ## 为什么必须自己算高度，而不是写死 88rpx
 *
 * 各家手机的**状态栏高度差别很大**（刘海屏 44px+，老机型 20px），
 * 微信右上角的胶囊按钮位置也随之变化。把高度写死会导致两种典型错位：
 * 安卓上标题被状态栏压住，或者 iPhone 上标题与胶囊不在同一水平线。
 *
 * 官方给的解是 `wx.getMenuButtonBoundingClientRect()`：拿胶囊的实际位置
 * 反推导航栏几何。这里用的是业界通用的推导方式：
 *
 *   上边距 = 胶囊顶 - 状态栏高        （胶囊离状态栏还有多少空隙）
 *   栏高   = 胶囊高 + 上边距 × 2      （上下对称留同样的空隙）
 *
 * 这样标题的垂直中线**必然**与胶囊中线重合 —— 这是「看起来对不对齐」的唯一判据。
 *
 * ## 为什么右侧要留出胶囊的宽度
 *
 * 设计稿里右上角那个圆形其实是**微信自己的胶囊**（「···」+「⊙」）。
 * 页面画不出也盖不住它，所以这里不去重复画一个圆，而是：
 *   1. 把内容区的右边距让开整个胶囊宽度，避免内容被胶囊压住；
 *   2. 在胶囊**左边**放一个「田」字格图标 —— 设计稿里确实有它，
 *      解耦于胶囊存在，长得像四个点组成的方阵。
 */
Component({
  options: {
    addGlobalClass: true,
    styleIsolation: "apply-shared"
  },

  properties: {
    /** 居中标题。 */
    title: {
      type: String,
      value: ""
    },
    /**
     * 左侧动作：
     *  - `search` 首页用，圆形放大镜（设计稿）
     *  - `home`   其余主页面，方形房子
     *  - `back`   二级页面，返回箭头
     */
    left: {
      type: String,
      value: "home"
    },
    /**
     * 是否显示右上角方点阵。
     *
     * 默认**不显示**：它是「关于/帮助」入口，只在四个主页面有意义。
     * 详情、编辑这类二级页面上多一个点，只会让「返回」这件事显得不确定
     * （用户会以为右上角是更多操作菜单，点开却是帮助）。
     */
    more: {
      type: Boolean,
      value: false
    },
    /**
     * 深色图标模式。用于头部是**浅色**的页面（如详情页的米色/浅紫头部）：
     * 白图标压浅底看不清，此时圆片底色加深、图标转白由 CSS 的
     * `--nav-tint` 机制处理（见 index.wxss 的 `.app-navbar--on-light`）。
     */
    onLight: {
      type: Boolean,
      value: false
    }
  },

  data: {
    /** 状态栏高度（px），兜底 20 是老机型的常见值。 */
    statusBarHeight: 20,
    /** 导航栏本身高度（px，不含状态栏）。 */
    barHeight: 44,
    /** 右侧胶囊的总占位宽（px），用于让开它。 */
    capsuleWidth: 0
  },

  lifetimes: {
    attached() {
      let statusBarHeight = 20;
      let barHeight = 44;
      let capsuleWidth = 108;
      let windowWidth = 375;

      /*
       * `getWindowInfo` 是新接口，`getSystemInfoSync` 已废弃但仍可用；
       * 两者都可能在极端情况下抛错，所以分开 try、各自兜底。
       */
      try {
        const info = typeof wx.getWindowInfo === "function"
          ? wx.getWindowInfo()
          : wx.getSystemInfoSync();
        if (info) {
          if (typeof info.statusBarHeight === "number") {
            statusBarHeight = info.statusBarHeight;
          }
          if (typeof info.windowWidth === "number" && info.windowWidth > 0) {
            windowWidth = info.windowWidth;
          }
        }
      } catch {
        // 拿不到就用兜底值，导航栏仍然可用，只是可能差几个像素。
      }

      try {
        const capsule = wx.getMenuButtonBoundingClientRect();
        /*
         * 部分机型/开发者工具会返回全 0，这时按「没有胶囊」处理，
         * 否则会算出 barHeight = 0，整条导航栏塌掉。
         */
        if (capsule && capsule.height > 0 && capsule.top > 0) {
          const gap = capsule.top - statusBarHeight;
          // gap 为负说明状态栏读数不可信（胶囊压在状态栏里），退回默认间距 4px。
          const safeGap = gap > 0 ? gap : 4;
          barHeight = capsule.height + safeGap * 2;
          // 屏幕右缘到胶囊左边的距离；右侧内容让开这么多就不会被胶囊压住。
          capsuleWidth = Math.max(0, windowWidth - capsule.left);
        }
      } catch {
        // 用兜底宽度。
      }

      this.setData({ statusBarHeight, barHeight, capsuleWidth });
    }
  },

  methods: {
    onLeftTap() {
      const { left } = this.data;
      /*
       * 让组件自己决定行为，调用方不必重复接一遍。
       *
       * 主页面之间用 `reLaunch`（与底部导航一致，不堆积页面栈）；
       * 二级页面用 `navigateBack`，回不去时（例如从分享直接进入）
       * 兜底 `reLaunch` 到首页，避免用户卡在一个没有出路的页面。
       */
      if (left === "search") {
        this.triggerEvent("search");
        return;
      }
      if (left === "back") {
        wx.navigateBack({
          fail() {
            wx.reLaunch({ url: "/pages/home/index" });
          }
        });
        return;
      }
      wx.reLaunch({ url: "/pages/home/index" });
    },

    /**
     * 右上角方点阵。它**不是**微信胶囊，是页面自己的入口。
     * 目前承载「关于/帮助」，避免做出一个点了没反应的装饰。
     */
    onMoreTap() {
      wx.showActionSheet({
        itemList: ["使用说明", "关于本项目"],
        success: (result) => {
          const text = result.tapIndex === 0
            ? "「宝贝回家」用于清华校园内的失物招领：发布公开线索，或碰一碰带标签的物品直接认领。联系方式只在处理申请时展示。"
            : "宝贝回家 · 水木书院\n清华校园失物招领小程序\n由同学共建，数据仅用于校园内失物招领。";
          wx.showModal({
            title: result.tapIndex === 0 ? "使用说明" : "关于本项目",
            content: text,
            showCancel: false,
            confirmText: "知道了"
          });
        },
        // 用户点空白处关掉选择器属于正常操作，不提示。
        fail() {}
      });
    }
  }
});
