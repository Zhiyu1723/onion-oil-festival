import assert from "node:assert/strict";
import test from "node:test";
import { describeBindHost, isCloudRuntime, isLoopbackOnly, resolveBindHost } from "../src/bind.js";

test("isLoopbackOnly：认得各种回环写法，不误伤对外地址", () => {
  // 回环
  assert.equal(isLoopbackOnly("127.0.0.1"), true);
  assert.equal(isLoopbackOnly("127.1.2.3"), true);
  assert.equal(isLoopbackOnly("localhost"), true);
  assert.equal(isLoopbackOnly("LocalHost"), true);
  assert.equal(isLoopbackOnly("::1"), true);
  assert.equal(isLoopbackOnly("[::1]"), true);
  assert.equal(isLoopbackOnly("  127.0.0.1  "), true);

  // 对外地址不能被改写
  assert.equal(isLoopbackOnly("0.0.0.0"), false);
  assert.equal(isLoopbackOnly("::"), false);
  assert.equal(isLoopbackOnly("10.0.0.5"), false);
  // 注意这个：172.0.0.1 不是回环（回环只有 127/8）
  assert.equal(isLoopbackOnly("172.0.0.1"), false);
  // 未设置时不算回环（走默认值）
  assert.equal(isLoopbackOnly(undefined), false);
  assert.equal(isLoopbackOnly(""), false);
});

test("isCloudRuntime：只认平台注入变量，不把业务配置当容器标记", () => {
  assert.equal(isCloudRuntime({}), false);
  assert.equal(isCloudRuntime({ HOST: "0.0.0.0" }), false);
  assert.equal(isCloudRuntime({ CBR_ENV_ID: "prod-d4gxo2fnv6d5a0618" }), true);

  // 关键回归：MYSQL_ADDRESS 在本地 .env 里也有，**不能**当容器标记，
  // 否则本地开发会被误判成托管环境、HOST=127.0.0.1 被改写，
  // 局域网真机调试随之失效（这是实测踩到的坑）。
  assert.equal(isCloudRuntime({ MYSQL_ADDRESS: "127.0.0.1:3307" }), false);
});

test("托管环境下忽略回环 HOST——这正是线上不可用的根因", () => {
  // 复现故障：本地 .env 的 HOST=127.0.0.1 若被带进容器，
  // 服务原来会照着绑回环，平台路由与健康检查都连不上。
  const resolution = resolveBindHost({
    env: { HOST: "127.0.0.1", CBR_ENV_ID: "prod-x" },
    cloud: true
  });
  assert.equal(resolution.host, "0.0.0.0");
  assert.equal(resolution.overridden, true);
  assert.equal(resolution.requested, "127.0.0.1");

  // localhost 同样处理
  const localhost = resolveBindHost({ env: { HOST: "localhost" }, cloud: true });
  assert.equal(localhost.host, "0.0.0.0");
  assert.equal(localhost.overridden, true);
});

test("托管环境下显式指定的对外地址要尊重，不能一律改写", () => {
  const resolution = resolveBindHost({ env: { HOST: "0.0.0.0" }, cloud: true });
  assert.equal(resolution.host, "0.0.0.0");
  assert.equal(resolution.overridden, false);

  const specific = resolveBindHost({ env: { HOST: "10.0.0.5" }, cloud: true });
  assert.equal(specific.host, "10.0.0.5");
  assert.equal(specific.overridden, false);
});

test("本地开发保留 HOST=127.0.0.1——那是正常用法，不能改写", () => {
  const resolution = resolveBindHost({ env: { HOST: "127.0.0.1" }, cloud: false });
  assert.equal(resolution.host, "127.0.0.1");
  assert.equal(resolution.overridden, false);
});

test("未设置 HOST 时默认监听全部网卡", () => {
  // 真机调试需要局域网访问，默认必须是 0.0.0.0。
  assert.equal(resolveBindHost({ env: {}, cloud: false }).host, "0.0.0.0");
  assert.equal(resolveBindHost({ env: {}, cloud: true }).host, "0.0.0.0");
});

test("describeBindHost：改写时明确说明原因，便于只看日志就能定位", () => {
  const overridden = describeBindHost({
    host: "0.0.0.0",
    overridden: true,
    requested: "127.0.0.1",
    cloud: true
  });
  assert.match(overridden, /0\.0\.0\.0/);
  assert.match(overridden, /127\.0\.0\.1/);
  assert.match(overridden, /忽略/);

  const normal = describeBindHost({ host: "0.0.0.0", overridden: false, cloud: true });
  assert.match(normal, /监听地址：0\.0\.0\.0/);
  assert.doesNotMatch(normal, /忽略/);
});
