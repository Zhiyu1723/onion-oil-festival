/**
 * 云就绪闸门的测试。
 *
 * 这个小模块处理的是**时序**问题，而时序 bug 只在真机上偶发出现，靠人工测
 * 很难稳定复现。所以这里用假的 `wx.cloud` 精确控制 init 何时完成，把三种
 * 情况钉死：init 未完成、init 失败、环境不提供云能力。
 *
 * 不用真实小程序环境：`wx.cloud` 是全局对象，直接替换即可。
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  callCloudWithRetry,
  ensureCloudContainerReady,
  isCloudNotReadyError,
  resetCloudReadyForTests
} from "../miniprogram/utils/cloud-ready.js";

interface FakeCloudOptions {
  /** init 何时决议：'immediate' 同步完成，'async' 下一轮事件循环完成。 */
  initMode?: "immediate" | "async" | "reject";
  /** 前 N 次 callContainer 报「未就绪」，之后成功。 */
  notReadyTimes?: number;
  /** 完全不提供 wx.cloud（模拟基础库没注入云能力）。 */
  missingCloud?: boolean;
}

function installFakeCloud(options: FakeCloudOptions = {}) {
  const state = {
    initCalls: 0,
    callCalls: 0
  };

  if (options.missingCloud) {
    (globalThis as { wx?: unknown }).wx = {};
    return state;
  }

  const cloud = {
    init() {
      state.initCalls += 1;
      if (options.initMode === "reject") {
        return Promise.reject(new Error("init 失败了"));
      }
      if (options.initMode === "async") {
        return new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      // 同步完成：基础库的实际行为就是「调用即生效」。
      return undefined;
    },
    callContainer() {
      state.callCalls += 1;
      const remaining = options.notReadyTimes ?? 0;
      if (state.callCalls <= remaining) {
        // 官方文档里 init 未完成时就是这个报错。
        return Promise.reject({ errMsg: "Cloud API isn't enabled" });
      }
      return Promise.resolve({ statusCode: 200, data: { ok: true } });
    }
  };

  (globalThis as { wx?: unknown }).wx = { cloud };
  return state;
}

test("isCloudNotReadyError：只认官方那一种报错串", () => {
  assert.equal(isCloudNotReadyError({ errMsg: "Cloud API isn't enabled" }), true);
  assert.equal(isCloudNotReadyError(new Error("Cloud API isn't enabled")), true);
  // 其他错误不能被当成「还没就绪」，否则会无意义重试、掩盖真实故障。
  assert.equal(isCloudNotReadyError({ errMsg: "服务不存在" }), false);
  assert.equal(isCloudNotReadyError(new Error("network timeout")), false);
  assert.equal(isCloudNotReadyError(undefined), false);
});

test("闸门会等 init 完成，且多次调用只 init 一次", async () => {
  resetCloudReadyForTests();
  const state = installFakeCloud({ initMode: "async" });

  await Promise.all([
    ensureCloudContainerReady("prod-x"),
    ensureCloudContainerReady("prod-x"),
    ensureCloudContainerReady("prod-x")
  ]);

  assert.equal(state.initCalls, 1, "并发调用应复用同一个 init");
});

test("init 未完成导致的报错会自动重试并最终成功", async () => {
  resetCloudReadyForTests();
  // 前两次报「未就绪」，第三次成功——模拟 init 尚未生效的窗口。
  installFakeCloud({ initMode: "immediate", notReadyTimes: 2 });

  const result = await callCloudWithRetry("prod-x", (cloud) =>
    cloud.callContainer({} as ICloud.CallContainerParam)
  );

  assert.deepEqual(result, { statusCode: 200, data: { ok: true } });
});

test("环境不提供 wx.cloud 时给出可定位的说明，而不是 not a function", async () => {
  resetCloudReadyForTests();
  installFakeCloud({ missingCloud: true });

  await assert.rejects(
    () => ensureCloudContainerReady("prod-x"),
    (error: Error) => {
      // 真机排查最怕看到 "cloud.init is not a function" 这类无信息量报错。
      assert.match(error.message, /wx\.cloud/);
      assert.match(error.message, /2\.23\.0/);
      return true;
    }
  );
});

test("init 失败后不缓存失败状态，下次仍可重试", async () => {
  resetCloudReadyForTests();

  // 第一版：init 抛错。记录它被调用了几次。
  let firstInitCalls = 0;
  (globalThis as { wx?: unknown }).wx = {
    cloud: {
      init() {
        firstInitCalls += 1;
        return Promise.reject(new Error("init 失败了"));
      }
    }
  };

  await assert.rejects(() => ensureCloudContainerReady("prod-x"));
  assert.equal(firstInitCalls, 1, "第一次应当真的调用了 init");

  // 换成能成功的实现。闸门必须能重新尝试，否则一次偶发失败会让整个会话
  // 再也用不了云通道（真机上的表现是「重启小程序才恢复」）。
  let secondInitCalls = 0;
  (globalThis as { wx?: unknown }).wx = {
    cloud: {
      init() {
        secondInitCalls += 1;
        return undefined;
      }
    }
  };

  await ensureCloudContainerReady("prod-x");
  assert.equal(secondInitCalls, 1, "失败后必须能重新 init，而不是一直复用失败的 Promise");
});

test("envId 为空时不 init（局域网模式不该碰云能力）", async () => {
  resetCloudReadyForTests();
  const state = installFakeCloud({ initMode: "immediate" });

  await ensureCloudContainerReady("");

  assert.equal(state.initCalls, 0);
});
