import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDevIdentityProvider } from "../src/identity.js";
import { buildServer } from "../src/server.js";

/**
 * 门禁与登录链路的**接口级**验证。
 *
 * gate.test.ts 覆盖判定规则本身；这里验证规则真的接上了、
 * 并且走完整登录流程后能拿到可用的会话。
 *
 * 注意这些用例**不传** `identityRequired`：
 * 目的正是验证默认值（开启门禁）的行为，而不是假设出来的行为。
 */
async function makeApp() {
  const root = mkdtempSync(path.join(os.tmpdir(), "guixun-identity-"));
  const app = await buildServer({
    databasePath: ":memory:",
    uploadsDir: path.join(root, "uploads"),
    webDistDir: path.join(root, "web"),
    seed: true,
    identityProvider: createDevIdentityProvider({}, () => 1_000)
  });
  return { app, root };
}

test("门禁默认生效：未登录访问业务接口返回 401", async (context) => {
  const { app, root } = await makeApp();
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  for (const url of ["/api/items", "/api/claims"]) {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 401, `${url} 应当被门禁拦截`);
    assert.equal(response.json().error.code, "IDENTITY_REQUIRED");
  }

  // 健康检查与认证状态必须仍然可访问，否则前端连「要登录」都问不到。
  const health = await app.inject({ method: "GET", url: "/api/health" });
  assert.equal(health.statusCode, 200);

  const status = await app.inject({ method: "GET", url: "/api/auth/status" });
  assert.equal(status.statusCode, 200);
  const body = status.json();
  assert.equal(body.identity.provider, "development");
  assert.equal(body.identity.required, true);
  assert.equal(body.identity.authenticated, false);
});

test("临时设备身份（x-user-id）不能绕过门禁", async (context) => {
  const { app, root } = await makeApp();
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  // 门禁前，x-user-id 是没登录时的临时身份。启用门禁后它**不再**算已认证，
  // 否则只要随便编一个设备 ID 就能读到全部数据，门禁形同虚设。
  const response = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: { "x-user-id": "anon-device-0001" }
  });
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "IDENTITY_REQUIRED");
});

test("完整登录链路：发起 → 回调 → 会话可用，且票据只能用一次", async (context) => {
  const { app, root } = await makeApp();
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const start = await app.inject({
    method: "POST",
    url: "/api/auth/identity/start",
    payload: { returnUrl: "/" }
  });
  assert.equal(start.statusCode, 200);
  const started = start.json() as { state: string; loginUrl: string; completed: boolean };
  assert.equal(started.completed, false);
  assert.ok(started.state);

  // 开发身份的跳转地址指向本地回调，等价于「学校把浏览器送回来」。
  const callbackUrl = new URL(started.loginUrl);
  assert.equal(callbackUrl.pathname, "/api/auth/dev/complete");

  const callback = await app.inject({
    method: "GET",
    url: `${callbackUrl.pathname}${callbackUrl.search}`
  });
  assert.equal(callback.statusCode, 302);

  const location = callback.headers.location ?? "";
  // 回跳地址指向新的页面路径，令牌在 hash 里（不进入服务端日志与 Referer）。
  assert.ok(location.startsWith("/"));
  const token = new URL(location, "http://localhost").hash.replace(/^#token=/, "");
  assert.ok(token, "回调必须带出会话令牌");

  // 拿到令牌后必须能正常访问业务接口。
  const items = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(items.statusCode, 200);

  // 会话有效时 status 应当报告已认证。
  const status = await app.inject({
    method: "GET",
    url: "/api/auth/status",
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(status.json().identity.authenticated, true);

  // 票据重放必须失败：同一个 state 已经消费过。
  const replay = await app.inject({
    method: "GET",
    url: `${callbackUrl.pathname}${callbackUrl.search}`
  });
  assert.equal(replay.statusCode, 400);
  assert.equal(replay.json().error.code, "LOGIN_EXPIRED");
});

test("回调时篡改票据必须被拒绝", async (context) => {
  const { app, root } = await makeApp();
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const start = await app.inject({
    method: "POST",
    url: "/api/auth/identity/start",
    payload: {}
  });
  const started = start.json() as { state: string };

  const forged = await app.inject({
    method: "GET",
    url: `/api/auth/dev/complete?state=${started.state}&ticket=forged`
  });
  assert.equal(forged.statusCode, 401);
  assert.equal(forged.json().error.code, "IDENTITY_REJECTED");
});

test("未发起过的 state 不能直接完成登录", async (context) => {
  const { app, root } = await makeApp();
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  // 不先调 start 就拿一个自造的 state 去回调，必须失败——
  // 否则任何人都能凭空造出会话。
  const viaGet = await app.inject({
    method: "GET",
    url: "/api/auth/dev/complete?state=made-up-state&ticket=made-up"
  });
  assert.equal(viaGet.statusCode, 400);
  assert.equal(viaGet.json().error.code, "LOGIN_EXPIRED");

  const viaPost = await app.inject({
    method: "POST",
    url: "/api/auth/dev/complete",
    payload: { state: "made-up-state", ticket: "made-up" }
  });
  assert.equal(viaPost.statusCode, 400);
  assert.equal(viaPost.json().error.code, "LOGIN_EXPIRED");
});

test("小程序路径：POST 完成登录直接拿到会话令牌", async (context) => {
  const { app, root } = await makeApp();
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  // 小程序无法跟随服务端重定向，因此走 POST 换 JSON。
  const start = await app.inject({
    method: "POST",
    url: "/api/auth/identity/start",
    payload: { returnUrl: "/" }
  });
  const started = start.json() as { state: string; loginUrl: string };

  const ticket = new URL(started.loginUrl, "http://localhost").searchParams.get("ticket");
  assert.ok(ticket);

  const complete = await app.inject({
    method: "POST",
    url: "/api/auth/dev/complete",
    payload: { state: started.state, ticket }
  });
  assert.equal(complete.statusCode, 200);
  const body = complete.json() as { token: string; provider: string; returnUrl: string };
  assert.ok(body.token);
  assert.equal(body.provider, "development");
  assert.equal(body.returnUrl, "/");

  // 拿到的令牌必须是可用的。
  const items = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: { authorization: `Bearer ${body.token}` }
  });
  assert.equal(items.statusCode, 200);

  // 同一个 state 用 POST 再消费一次也必须失败。
  const again = await app.inject({
    method: "POST",
    url: "/api/auth/dev/complete",
    payload: { state: started.state, ticket }
  });
  assert.equal(again.statusCode, 400);
});

test("发起登录时的 returnUrl 必须同源，防止开放重定向", async (context) => {
  const { app, root } = await makeApp();
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const response = await app.inject({
    method: "POST",
    url: "/api/auth/identity/start",
    payload: { returnUrl: "https://evil.example.com/steal" }
  });
  assert.equal(response.statusCode, 200);
  // 外站地址必须被丢弃并回落到站内根路径。
  assert.equal(response.json().returnUrl, "/");

  // 站内地址要原样保留，否则正常跳转会被误伤。
  const internal = await app.inject({
    method: "POST",
    url: "/api/auth/identity/start",
    payload: { returnUrl: "/publish?from=home" }
  });
  assert.equal(internal.json().returnUrl, "/publish?from=home");
});

test("门禁启用且身份提供者未就绪时拒绝启动，而不是放行", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "guixun-identity-fail-"));
  try {
    await assert.rejects(
      () =>
        buildServer({
          databasePath: ":memory:",
          uploadsDir: path.join(root, "uploads"),
          webDistDir: path.join(root, "web"),
          seed: false,
          // 模拟「配了真实提供者但漏填参数」：最危险的情况是服务照常起来、
          // 门禁看起来在生效，实际却没有可用凭据。
          identityProvider: {
            name: "tsinghua-cas",
            configured: false,
            missing: ["THU_CAS_SERVICE（学校分配的 service 标识）"],
            begin: async () => {
              throw new Error("不应被调用");
            },
            complete: async () => {
              throw new Error("不应被调用");
            }
          }
        }),
      /IDENTITY_REQUIRED=1/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
