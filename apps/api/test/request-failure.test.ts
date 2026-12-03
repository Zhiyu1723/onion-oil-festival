import assert from "node:assert/strict";
import test from "node:test";
import {
  describeChooseMediaFailure,
  describeRequestFailure
} from "../../miniapp/miniprogram/utils/request-failure.js";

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

/**
 * 这组守的是真机上实测暴露的问题：
 *
 * 微信在「隐私指引未声明该接口要采集的信息类型」时报 `fail api scope`。
 * 它不是权限问题，也不是用户拒绝——授权弹窗根本不会出现。
 * 当时的实现把**所有**非取消失败都报成「请检查相册或相机权限」，
 * 于是排查方向一路跑偏到手机权限设置，而权限完全正常。
 */
test("api scope 失败必须指出是后台隐私声明问题，不能说成权限", () => {
  const message = describeChooseMediaFailure("chooseMedia:fail api scope");
  assert.ok(message);
  assert.match(message, /隐私保护指引/);
  assert.doesNotMatch(message, /相册或相机权限/);
});

test("用户取消返回 null（正常操作，不该弹错误）", () => {
  assert.equal(
    describeChooseMediaFailure("chooseMedia:fail cancel"),
    null
  );
});

test("真正的权限被拒才提示检查权限", () => {
  const message = describeChooseMediaFailure("chooseMedia:fail auth deny");
  assert.ok(message);
  assert.match(message, /权限/);
});

test("其它失败要带上原始 errMsg，便于定位", () => {
  const message = describeChooseMediaFailure("chooseMedia:fail 某些未知原因");
  assert.ok(message);
  assert.match(message, /某些未知原因/);
});

