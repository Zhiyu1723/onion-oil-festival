import assert from "node:assert/strict";
import test from "node:test";
import { describeRequestFailure } from "../../miniapp/miniprogram/utils/request-failure.js";

/**
 * 这组测试守的是一个真机上踩过的坑：
 *
 * 预览包强制校验域名时，`wx.request` 会 fail，而当时的实现把它和
 * 「真的连不上」报成同一句话，导致排查方向完全跑偏——网络上明明是通的
 * （手机浏览器能打开同一个地址），却一直去查网络。
 */
test("域名校验失败要给出可执行的说明，而不是「检查网络」", () => {
  const message = describeRequestFailure("request:fail url not in domain list");
  assert.match(message, /合法域名/);
  assert.doesNotMatch(message, /无法连接服务器/);
});

test("域名失败的中文 errMsg 也能识别", () => {
  const message = describeRequestFailure("request:fail 域名不合法");
  assert.match(message, /合法域名/);
});

test("超时要提示检查是否同一网络", () => {
  const message = describeRequestFailure("request:fail timeout");
  assert.match(message, /超时/);
});

test("其它失败保持通用提示", () => {
  const message = describeRequestFailure("request:fail something else");
  assert.match(message, /无法连接服务器/);
});

test("异常输入不应抛错", () => {
  for (const input of [undefined, null, "", 123, {}]) {
    assert.equal(typeof describeRequestFailure(input), "string");
  }
});
