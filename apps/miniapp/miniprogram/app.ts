import { fetchAuthStatus } from "./utils/identity";
import { addPendingResolver, registerPrivacyListener } from "./utils/privacy";
import { clearSession, readSessionToken } from "./utils/session";

const LOGIN_PAGE = "/pages/login/index";

/** 登录检查是否正在进行，避免 onLaunch 与页面 onShow 并发发起。 */
let gateCheck: Promise<boolean> | null = null;

/**
 * 检查访客门禁，未登录时跳到登录页。
 *
 * 返回「是否已放行」。各页面的 `onShow` 也调用它，覆盖一种情况：
 * 用户从登录页返回首页后会话又失效了（例如服务端重启过）。
 *
 * 之所以不把 `pages/login/index` 放在 `pages` 第一位当首页，
 * 是因为登录成功后要回到首页；用 reLaunch 能保证 tabbar 状态正确，
 * 而把登录页设为首屏会让每次冷启动都先闪一下登录界面。
 */
export function ensureIdentityAccess(options: { force?: boolean } = {}): Promise<boolean> {
  if (gateCheck && !options.force) {
    return gateCheck;
  }

  gateCheck = (async () => {
    const token = readSessionToken();

    let status;
    try {
      // 把本地令牌一起发过去，由**服务端**回答是否已认证。
      // 不能只信本地存的过期时间：令牌可能已被服务端清理（例如重启过、
      // 或会话被撤销），那种情况下本地时间戳仍然是「未过期」。
      status = await fetchAuthStatus(token);
    } catch {
      // 服务端不可达时不跳登录页：那样用户会看到一个登录按钮，
      // 点了也只会再次失败。让页面自己展示「连不上服务端」更清楚。
      return true;
    }

    if (!status.identity.required) {
      return true;
    }
    if (status.identity.authenticated) {
      return true;
    }

    // 门禁开着但服务端不认这个令牌：清掉残留，避免后续请求一直 401。
    if (token) {
      clearSession();
    }

    wx.reLaunch({ url: LOGIN_PAGE });
    return false;
  })();

  return gateCheck;
}

App({
  onLaunch() {
    wx.setNavigationBarColor({
      frontColor: "#000000",
      backgroundColor: "#f6f1fa"
    });

    // 隐私授权监听只在这里注册一次。
    //
    // wx.onNeedPrivacyAuthorization 是覆盖式注册。若改由各页面的
    // privacy-gate 组件在 attached 里注册，每次进入新页面都会覆盖前一个，
    // 返回旧页面后监听就不再属于它，隐私接口会一直停在 pending。
    registerPrivacyListener((resolve, eventInfo) => {
      addPendingResolver(resolve, String(eventInfo?.referrer ?? ""));
    });

    // 门禁检查不阻塞启动流程：先让首页画出来，
    // 未登录时由 reLaunch 切到登录页。
    void ensureIdentityAccess();
  }
});
