/**
 * 触觉反馈的测试。
 *
 * 这个模块本身只有十几行，但它有一个**必须成立**的性质：无论底层 API 是否
 * 存在、是否抛异常，都不能让业务流程失败。原因是震动权限可以被用户关掉，
 * 基础库版本也可能不带 `vibrateShort` —— 发布成功的那一刻如果因为震动失败
 * 而走进 catch 分支，用户会看到「发布失败」，而东西其实已经发布出去了。
 *
 * 这种「成功被记成失败」的 bug 很难在真机上复现（需要刚好关掉震动权限），
 * 所以用假的 `wx` 把它钉死在测试里。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { hapticDestructive, hapticSuccess } from "../miniprogram/utils/haptics.js";

interface Recorded {
  type?: string;
  fail?: () => void;
}

/** 装一个假的 wx，并记录每次震动调用。 */
function installFakeWx(
  impl: "ok" | "missing" | "throws" | "callsFail"
): Recorded[] {
  const calls: Recorded[] = [];

  if (impl === "missing") {
    (globalThis as { wx?: unknown }).wx = {};
    return calls;
  }

  (globalThis as { wx?: unknown }).wx = {
    vibrateShort(options: Recorded) {
      calls.push(options);
      if (impl === "throws") {
        throw new Error("vibrateShort 不可用");
      }
      if (impl === "callsFail") {
        options.fail?.();
      }
    }
  };
  return calls;
}

test("hapticSuccess 用 medium 强度", () => {
  const calls = installFakeWx("ok");
  hapticSuccess();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, "medium");
});

test("hapticDestructive 用 heavy 强度，与成功区分开", () => {
  const calls = installFakeWx("ok");
  hapticDestructive();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, "heavy");
});

test("环境没有 vibrateShort 时静默跳过，不抛异常", () => {
  installFakeWx("missing");
  assert.doesNotThrow(() => hapticSuccess());
  assert.doesNotThrow(() => hapticDestructive());
});

test("vibrateShort 自己抛异常时不冒泡出去", () => {
  installFakeWx("throws");
  // 关键：这里若抛出，publish 的 catch 会把「发布成功」改写成「发布失败」。
  assert.doesNotThrow(() => hapticSuccess());
});

test("震动失败回调被接住，不产生未处理的异常", () => {
  installFakeWx("callsFail");
  assert.doesNotThrow(() => hapticDestructive());
});
