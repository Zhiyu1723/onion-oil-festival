import {
  openPrivacyContract,
  setPendingResolver,
  takePendingResolver,
  type PrivacyResolveOptions
} from "../../utils/privacy";

/**
 * 已安装的 miniprogram-api-typings 把 onNeedPrivacyAuthorization 的回调
 * 标注为只接收一个参数（GeneralCallbackResult），但基础库实际会传入
 * (resolve, eventInfo)。这里按真实运行时签名声明，避免被过时的类型定义
 * 误导；如果将来官方类型更新，可直接删除这个别名。
 */
interface PrivacyAuthorizationEventInfo {
  referrer?: string;
}

type NeedPrivacyAuthorizationListener = (
  resolve: (options: PrivacyResolveOptions) => void,
  eventInfo?: PrivacyAuthorizationEventInfo
) => void;

/**
 * 隐私授权弹窗。
 *
 * 采集照片与联系方式属于个人信息，微信要求用户轻触
 * `<button open-type="agreePrivacyAuthorization">` 后才能继续调用隐私接口。
 * 因此这个弹窗必须包含该按钮，不能在 JS 里直接判定「用户已同意」。
 */
Component({
  data: {
    visible: false,
    referrer: ""
  },

  lifetimes: {
    attached() {
      const register = wx.onNeedPrivacyAuthorization as unknown as (
        listener: NeedPrivacyAuthorizationListener
      ) => void;

      register((resolve, eventInfo) => {
        setPendingResolver(resolve);
        this.setData({
          visible: true,
          referrer: String(eventInfo?.referrer ?? "")
        });
      });
    }
  },

  methods: {
    /** 用户轻触同意按钮后由 bindagreeprivacyauthorization 触发。 */
    onAgree() {
      const resolver = takePendingResolver();
      this.setData({ visible: false });
      resolver?.({ event: "agree", buttonId: "privacy-agree" });
    },

    onDisagree() {
      const resolver = takePendingResolver();
      this.setData({ visible: false });
      resolver?.({ event: "disagree" });
    },

    openContract() {
      openPrivacyContract();
    },

    /** 阻止点击弹窗内容时穿透到遮罩。 */
    noop() {}
  }
});
