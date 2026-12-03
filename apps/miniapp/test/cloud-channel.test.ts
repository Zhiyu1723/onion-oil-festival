import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

/**
 * 云托管模式下**绝不能**再走 `wx.request`。
 *
 * ## 这个文件要防的是什么
 *
 * 表现：小程序报「不在以下 request 合法域名列表中」。
 *
 * 看到这条提示，第一反应通常是去小程序后台配服务器域名——但**配不了**：
 * 云托管走的是微信内网通道，压根没有域名；而 `wx.request` 的合法域名列表
 * 既**不接受 IP+端口**（写不了 `http://101.5.205.116:3001`），也**不接受 HTTP**。
 * 于是这个提示会一直存在，像是一个永远配不好的设置项。
 *
 * 真正的原因是**代码里还有地方在用 `wx.request`**。只要有一处漏掉，
 * 那个入口就仍然受域名校验，云托管配得再对也没用。所以这里断言：
 * 云托管模式下 `wx.request` 的调用次数必须是 **0**。
 *
 * ## 为什么用「改写配置 + 真跑代码」
 *
 * 云托管与否由 `config.local.ts` 的 `cloudEnvId` 决定，而它是**编译期常量**
 * （`config.ts` 顶部 import 后直接读）。所以只能临时改写那个文件、再 import
 * 真实模块来跑。也正因为它被编译期固化，**一个进程只能验证一种模式**——
 * 域名模式因此放在 `lan-channel.test.ts`（测试运行器按文件分进程）。
 */

const miniappRoot = path.resolve(
  import.meta.dirname,
  "../../miniapp/miniprogram"
);
const localConfigPath = path.join(miniappRoot, "config.local.ts");
const originalConfig = readFileSync(localConfigPath, "utf8");

/** Windows 上动态 import 必须给 `file://` URL，否则把 `E:` 当协议。 */
function importMiniappModule(relativePath: string) {
  return import(pathToFileURL(path.join(miniappRoot, relativePath)).href);
}

/** 写一份云托管模式的临时配置。 */
function writeCloudConfig(cloudEnvId: string) {
  writeFileSync(
    localConfigPath,
    `// 由测试临时写入，测试结束会还原。\n` +
      `export const cloudEnvId = ${JSON.stringify(cloudEnvId)};\n` +
      `export const localApiBaseUrl = "";\n`,
    "utf8"
  );
}

/**
 * 装一个假的 `wx`，记录所有网络 API 的调用。
 *
 * 本测试不关心请求成功与否，只关心**哪个 API 被调用了**。
 */
function installFakeWx() {
  const calls = {
    request: [] as string[],
    callContainer: [] as string[],
    uploadFile: [] as string[]
  };

  (globalThis as Record<string, unknown>).wx = {
    request(parameters: {
      url?: string;
      fail?: (e: unknown) => void;
      success?: (r: unknown) => void;
    }) {
      calls.request.push(String(parameters?.url ?? ""));
      // 模拟微信在域名校验失败时的真实行为，便于验证错误文案。
      parameters?.fail?.({ errMsg: "request:fail url not in domain list" });
      parameters?.success?.({ statusCode: 200, data: {} });
    },
    cloud: {
      init: (parameters: unknown) => parameters,
      callContainer(parameters: {
        path?: string;
        success?: (r: unknown) => void;
      }) {
        calls.callContainer.push(String(parameters?.path ?? ""));
        parameters?.success?.({ statusCode: 200, data: { ok: true, items: [] } });
      },
      uploadFile(parameters: { success?: (r: unknown) => void }) {
        calls.uploadFile.push("upload");
        parameters?.success?.({ fileID: "cloud://test/x.jpg" });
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

  return calls;
}

test("云托管模式：健康检查走 callContainer，不碰 wx.request", async (context) => {
  writeCloudConfig("test-env-abc123");
  context.after(() => {
    writeFileSync(localConfigPath, originalConfig, "utf8");
  });

  const calls = installFakeWx();
  const { checkApiHealth } = await importMiniappModule("utils/api.ts");

  const health = await checkApiHealth();

  assert.equal(
    calls.request.length,
    0,
    `云托管模式下不该调用 wx.request，实际调用了：${calls.request.join(", ")}`
  );
  assert.deepEqual(calls.callContainer, ["/api/health"]);
  assert.equal(health.ok, true);
  assert.match(health.detail, /云托管/);
  // 失败信息也不该把用户引向一个配不了的域名设置。
  assert.doesNotMatch(health.detail, /合法域名/);
});

test("云托管模式：业务请求走 callContainer，空令牌也能发", async (context) => {
  writeCloudConfig("test-env-abc123");
  context.after(() => {
    writeFileSync(localConfigPath, originalConfig, "utf8");
  });

  const calls = installFakeWx();
  const { listItems } = await importMiniappModule("utils/api.ts");

  // 云托管下 ensureSession() 返回空令牌（身份由请求头注入），请求仍须能发出。
  await listItems({}).catch(() => undefined);

  assert.equal(
    calls.request.length,
    0,
    `云托管模式下不该调用 wx.request，实际调用了：${calls.request.join(", ")}`
  );
  assert.ok(calls.callContainer.length > 0, "应当至少走一次 callContainer");
});
