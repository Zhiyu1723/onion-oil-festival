import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

/**
 * 域名模式（局域网真机调试）下**仍然**走 `wx.request`。
 *
 * 与 `cloud-channel.test.ts` 配对：那个文件断言云托管模式一次都不碰
 * `wx.request`，这个文件断言关掉云托管时行为没有退化——否则「修好云托管」
 * 可能顺手把局域网调试弄坏，而那条路是校内演示在用的。
 *
 * 单独一个文件是**必须的**：`cloudEnvId` 是编译期常量，被 `config.ts`
 * import 后固化，一个进程里改配置不会影响已加载的模块。测试运行器按文件
 * 分进程，所以两种模式各占一个文件才能都测到。
 *
 * 注意域名模式下访问 HTTP/IP 地址**会被微信拦下**（errMsg 里是
 * 「url not in domain list」），这正是仅开发版可用的原因：开发版能在
 * 开发者工具里勾选「不校验合法域名」，而预览/体验版不能。这里就按被拦下来验证。
 */

const miniappRoot = path.resolve(
  import.meta.dirname,
  "../../miniapp/miniprogram"
);
const localConfigPath = path.join(miniappRoot, "config.local.ts");
const originalConfig = readFileSync(localConfigPath, "utf8");

const LAN_BASE_URL = "http://192.168.1.50:3001";

test("域名模式：健康检查走 wx.request，且地址取自 localApiBaseUrl", async (context) => {
  writeFileSync(
    localConfigPath,
    `// 由测试临时写入，测试结束会还原。\n` +
      `export const cloudEnvId = "";\n` +
      `export const localApiBaseUrl = ${JSON.stringify(LAN_BASE_URL)};\n`,
    "utf8"
  );
  context.after(() => {
    writeFileSync(localConfigPath, originalConfig, "utf8");
  });

  const calls = { request: [] as string[], callContainer: [] as string[] };
  (globalThis as Record<string, unknown>).wx = {
    request(parameters: {
      url?: string;
      fail?: (e: unknown) => void;
      success?: (r: unknown) => void;
    }) {
      calls.request.push(String(parameters?.url ?? ""));
      parameters?.fail?.({ errMsg: "request:fail url not in domain list" });
      parameters?.success?.({ statusCode: 200, data: {} });
    },
    cloud: {
      init: (parameters: unknown) => parameters,
      callContainer(parameters: { path?: string }) {
        calls.callContainer.push(String(parameters?.path ?? ""));
      }
    },
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
    getStorageSync: () => "",
    setStorageSync: () => undefined,
    removeStorageSync: () => undefined,
    setNavigationBarColor: () => undefined,
    onNeedPrivacyAuthorization: () => undefined,
    login: (parameters: { success?: (r: unknown) => void }) =>
      parameters?.success?.({ code: "fake-code" }),
    getSystemInfoSync: () => ({ platform: "devtools" })
  };

  const { checkApiHealth } = await import(
    pathToFileURL(path.join(miniappRoot, "utils/api.ts")).href
  );
  const health = await checkApiHealth();

  assert.equal(calls.callContainer.length, 0, "域名模式不该走云托管");
  assert.equal(calls.request.length, 1, "应当恰好请求一次");
  assert.equal(calls.request[0], `${LAN_BASE_URL}/api/health`);
  // 被微信拦下时，提示要说清是域名校验问题，而不是误导成「网络不通」。
  assert.match(health.detail, /合法域名/);
});
