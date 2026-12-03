import { getCloudEnvId, useCloudContainer } from "./config";
import { addPendingResolver, registerPrivacyListener } from "./utils/privacy";
import { ensureSession, getOrCreateAnonymousId } from "./utils/session";

const LOGIN_RETRY_DELAY_MS = 800;
const LOGIN_MAX_ATTEMPTS = 2;

/**
 * 启动时建立会话。
 *
 * 登录用的是微信身份（`wx.login` → 服务端 `code2Session`），全程静默，
 * 用户不需要在界面上做任何操作，因此没有登录页。
 *
 * `anonymousId` 必须在这里就生成并传过去：服务端会用它把此前以匿名方式
 * 发布的信息迁移到微信身份下。等到登录时才生成会漏掉「首次启动到登录之间」
 * 这个窗口，用户在登录前发的内容就会留在匿名身份上、之后找不到。
 */
async function bootstrapSession(): Promise<void> {
  let lastError: unknown = null;

  for (let attempt = 0; attempt < LOGIN_MAX_ATTEMPTS; attempt += 1) {
    try {
      await ensureSession();
      return;
    } catch (error) {
      lastError = error;
      if (attempt + 1 < LOGIN_MAX_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, LOGIN_RETRY_DELAY_MS));
      }
    }
  }

  // 登录失败不阻断启动：各页面自己的请求会再触发一次登录，
  // 也会给出「连不上服务端」这类更具体的提示。
  // 这里只记录，避免把用户卡在白屏上。
  console.warn("启动时建立会话失败，将在页面请求时重试", lastError);
}

App({
  onLaunch() {
    wx.setNavigationBarColor({
      frontColor: "#000000",
      backgroundColor: "#f6f1fa"
    });

    // 云托管模式下必须先 init，否则 wx.cloud.callContainer 和
    // wx.cloud.uploadFile 都会失败。放在最前面：后面的会话建立和页面请求
    // 都依赖它。
    //
    // 用 traceUser 让调用在控制台可追溯；局域网模式下没有云环境，跳过。
    if (useCloudContainer()) {
      try {
        wx.cloud.init({
          env: getCloudEnvId(),
          traceUser: true
        });
      } catch (error) {
        // init 失败不在这里抛：各请求会给出更具体的报错，
        // 这里只记录，避免启动阶段白屏。
        console.error("云托管初始化失败", error);
      }
    }

    // 隐私授权监听只在这里注册一次。
    //
    // wx.onNeedPrivacyAuthorization 是覆盖式注册。若改由各页面的
    // privacy-gate 组件在 attached 里注册，每次进入新页面都会覆盖前一个，
    // 返回旧页面后监听就不再属于它，隐私接口会一直停在 pending。
    registerPrivacyListener((resolve, eventInfo) => {
      addPendingResolver(resolve, String(eventInfo?.referrer ?? ""));
    });

    // 先把临时身份准备好，再建立会话（迁移历史数据要用到它）。
    getOrCreateAnonymousId();
    void bootstrapSession();
  }
});
