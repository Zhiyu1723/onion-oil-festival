import assert from "node:assert/strict";
import { test } from "node:test";

import { createPrivacyQueue } from "../../miniapp/miniprogram/utils/privacy-queue.js";

/**
 * 这些用例覆盖一个真实存在过的缺陷：
 *
 * 早先的实现只用一个变量保存待处理的 resolve。当两个隐私接口同时挂起时，
 * 后一个会覆盖前一个，而微信要求「注册了监听就必须 resolve」——
 * 于是先触发的那个接口会永远停在 pending，用户看不到任何反应。
 *
 * 微信在官方说明里明确提到要处理「多个隐私接口同时调用」的情况。
 */

test("多个隐私接口同时挂起时全部被 settle，不会丢失", () => {
  const queue = createPrivacyQueue();
  const settled: string[] = [];

  queue.add((options) => settled.push(`first:${options.event}`));
  queue.add((options) => settled.push(`second:${options.event}`));
  queue.add((options) => settled.push(`third:${options.event}`));

  assert.equal(queue.pendingCount(), 3, "三个接口都应处于 pending");
  assert.equal(queue.hasPending(), true);

  queue.settle({ event: "agree", buttonId: "privacy-agree" });

  assert.deepEqual(
    settled,
    ["first:agree", "second:agree", "third:agree"],
    "三个接口都必须收到结算，任何一个被覆盖都会导致其永久挂起"
  );
  assert.equal(queue.hasPending(), false);
  assert.equal(queue.pendingCount(), 0);
});

test("settle 后队列清空，重复 settle 不再回调", () => {
  const queue = createPrivacyQueue();
  let calls = 0;
  queue.add(() => {
    calls += 1;
  });

  queue.settle({ event: "agree", buttonId: "privacy-agree" });
  queue.settle({ event: "agree", buttonId: "privacy-agree" });

  assert.equal(calls, 1, "结算过的回调不应被再次调用");
});

test("拒绝授权把所有挂起接口一起失败", () => {
  const queue = createPrivacyQueue();
  const events: string[] = [];
  queue.add((options) => events.push(options.event));
  queue.add((options) => events.push(options.event));

  queue.settle({ event: "disagree" });

  assert.deepEqual(events, ["disagree", "disagree"]);
});

test("只在队列由空变非空时通知显示，避免重复弹窗", () => {
  const visibility: boolean[] = [];
  const tracked = createPrivacyQueue({
    onVisibilityChange: (visible) => visibility.push(visible)
  });

  tracked.add(() => {});
  tracked.add(() => {});
  tracked.add(() => {});
  tracked.settle({ event: "agree", buttonId: "privacy-agree" });

  assert.deepEqual(
    visibility,
    [true, false],
    "连续多个接口只应触发一次显示、一次隐藏"
  );
});

test("记录最近一次触发授权的接口名", () => {
  const queue = createPrivacyQueue();
  queue.add(() => {}, "chooseMedia");
  assert.equal(queue.referrer(), "chooseMedia");

  queue.add(() => {});
  assert.equal(queue.referrer(), "chooseMedia", "未提供来源时保留上一次");
});

test("回调中再次触发授权不会被本次结算吞掉", () => {
  const queue = createPrivacyQueue();
  const settled: string[] = [];

  queue.add((options) => {
    settled.push(`first:${options.event}`);
    // 结算过程中又有一个隐私接口挂起。
    queue.add((next) => settled.push(`nested:${next.event}`));
  });

  queue.settle({ event: "agree", buttonId: "privacy-agree" });

  assert.deepEqual(settled, ["first:agree"]);
  assert.equal(queue.hasPending(), true, "结算期间新加入的回调应保留到下一轮");
});
