import {
  describeRedirectBlocker,
  fetchAuthStatus,
  IdentityError,
  startIdentityLogin,
  type AuthStatus
} from "../../utils/identity";
import { storeSession } from "../../utils/session";

Page({
  data: {
    checking: true,
    busy: false,
    error: "",
    /** 服务端身份配置说明，让「为什么进不去」一眼可见。 */
    providerMessage: "",
    providerName: "",
    /** 真实 CAS 需要 web-view，这里保存待打开的地址。 */
    pendingUrl: "",
    /** web-view 打开失败时的具体原因。 */
    redirectHint: ""
  },

  onLoad() {
    void this.refreshStatus();
  },

  async refreshStatus() {
    this.setData({ checking: true, error: "" });
    try {
      const status: AuthStatus = await fetchAuthStatus();
      this.setData({
        checking: false,
        providerName: status.identity.provider,
        providerMessage: status.identity.message
      });
    } catch (error) {
      this.setData({
        checking: false,
        error:
          error instanceof IdentityError
            ? error.message
            : "无法连接服务端，请确认后端已启动"
      });
    }
  },

  async onLogin() {
    if (this.data.busy) {
      return;
    }
    this.setData({ busy: true, error: "", redirectHint: "" });

    try {
      const result = await startIdentityLogin("/pages/home/index");

      if (result.kind === "session") {
        storeSession(result.token, result.expiresAt);
        // 用 reLaunch 清掉登录页，避免用户返回时又回到这里。
        wx.reLaunch({ url: "/pages/home/index" });
        return;
      }

      // 真实 CAS：需要把用户送到学校托管的登录页。
      this.setData({
        busy: false,
        pendingUrl: result.loginUrl,
        redirectHint: describeRedirectBlocker(result.loginUrl)
      });
    } catch (error) {
      this.setData({
        busy: false,
        error:
          error instanceof IdentityError
            ? error.message
            : "登录没有完成，请稍后再试"
      });
    }
  },

  onWebViewError(event: WechatMiniprogram.CustomEvent<{ errMsg?: string }>) {
    // web-view 打不开时给出可操作的原因，而不是留一个白屏。
    this.setData({
      redirectHint:
        `${this.data.redirectHint}\n打开失败：${event.detail?.errMsg ?? "未知原因"}`.trim()
    });
  },

  onBackToLogin() {
    this.setData({ pendingUrl: "", redirectHint: "" });
  }
});
