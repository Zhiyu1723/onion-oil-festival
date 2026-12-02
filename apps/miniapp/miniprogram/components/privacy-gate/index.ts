import {
  getPrivacyReferrer,
  hasPendingResolver,
  openPrivacyContract,
  settlePendingResolvers,
  subscribePrivacyVisibility
} from "../../utils/privacy";

/**
 * 隐私授权弹窗。
 *
 * 采集照片与联系方式属于个人信息，微信要求用户轻触
 * `<button open-type="agreePrivacyAuthorization">` 后相关接口才能继续。
 * 所以这个弹窗必须包含该按钮，不能在 JS 里直接判定「用户已同意」。
 *
 * 注意：**监听不在这里注册**。`wx.onNeedPrivacyAuthorization` 是覆盖式注册，
 * 由多个页面各自的组件注册会互相覆盖。注册在 `app.ts` 完成，本组件只负责
 * 展示与把用户的选择交回给 `utils/privacy` 结算。
 */
/**
 * 每个组件实例的退订函数。
 *
 * 用模块级 WeakMap 保存，而不是挂在组件实例上：组件实例的额外属性在
 * 类型定义里没有声明位置，挂在实例上需要额外的类型断言或声明合并。
 * WeakMap 不会阻止组件被回收。
 */
const unsubscribers = new WeakMap<object, () => void>();

Component({
  data: {
    visible: false,
    referrer: ""
  },

  lifetimes: {
    attached() {
      unsubscribers.set(
        this,
        subscribePrivacyVisibility((visible) => {
          this.setData({
            visible,
            referrer: visible ? getPrivacyReferrer() : ""
          });
        })
      );

      // 组件挂载时可能已有隐私接口在等待（例如页面切换过程中触发）。
      if (hasPendingResolver()) {
        this.setData({ visible: true, referrer: getPrivacyReferrer() });
      }
    },

    detached() {
      // 防御性判断：attached 里已经订阅，但 detached 未必总能拿到对应条目。
      const unsubscribe = unsubscribers.get(this);
      if (unsubscribe) {
        unsubscribe();
        unsubscribers.delete(this);
      }
    }
  },

  methods: {
    /** 用户轻触同意按钮后由 bindagreeprivacyauthorization 触发。 */
    onAgree() {
      settlePendingResolvers({ event: "agree", buttonId: "privacy-agree" });
    },

    onDisagree() {
      settlePendingResolvers({ event: "disagree" });
    },

    openContract() {
      openPrivacyContract();
    },

    /** 阻止点击弹窗内容时穿透到遮罩。 */
    noop() {}
  }
});
