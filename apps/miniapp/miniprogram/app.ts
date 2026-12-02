import { addPendingResolver, registerPrivacyListener } from "./utils/privacy";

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
  }
});
