import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildServer, describeLogin, readLoginRequired } from "../src/server.js";
import { createTestDatabase } from "./helpers/test-database.js";

/**
 * 登录门禁的**接口级**验证。
 *
 * 断言的是「默认不传 loginRequired 时的真实行为」，而不是假设出来的行为——
 * 门禁的默认值本身就是这里要验证的东西之一。
 */
async function makeApp(options: { loginRequired?: boolean } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "guixun-login-"));
  const testDatabase = await createTestDatabase({ label: "login_gate" });
  const app = await buildServer({
    database: testDatabase.database,
    uploadsDir: path.join(root, "uploads"),
    webDistDir: path.join(root, "web"),
    seed: options.loginRequired === false,
    ...(options.loginRequired === undefined
      ? {}
      : { loginRequired: options.loginRequired })
  });
  return { app, root };
}

/* ------------------------------------------------------------------ */
/* 环境判定                                                            */
/* ------------------------------------------------------------------ */

test("登录门禁默认开启", () => {
  assert.equal(readLoginRequired({}), true);
  assert.equal(readLoginRequired({ LOGIN_REQUIRED: "" }), true);
});

test("只有显式关闭才关闭门禁", () => {
  for (const value of ["0", "false", "FALSE", "no", "off", " off "]) {
    assert.equal(
      readLoginRequired({ LOGIN_REQUIRED: value }),
      false,
      `${value} 应当关闭门禁`
    );
  }
  // 拼错的值不应意外关闭门禁——那会导致数据直接裸露。
  for (const value of ["1", "true", "yes", "on", "fasle"]) {
    assert.equal(
      readLoginRequired({ LOGIN_REQUIRED: value }),
      true,
      `${value} 应当保持门禁开启`
    );
  }
});

test("状态说明能区分「门禁关闭」与「未配 AppSecret」", () => {
  assert.match(describeLogin(false, true), /门禁当前已关闭/);
  // 开发模式下要说清楚它并不校验真实微信身份，避免误解为已在拦人。
  assert.match(describeLogin(true, false), /缺少 WX_APPSECRET/);
  assert.match(describeLogin(true, true), /微信登录/);
});

/* ------------------------------------------------------------------ */
/* 门禁行为                                                            */
/* ------------------------------------------------------------------ */

test("门禁默认生效：未登录访问业务接口返回 401", async (context) => {
  const { app, root } = await makeApp();
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  for (const url of ["/api/items", "/api/claims"]) {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 401, `${url} 应当被门禁拦截`);
    assert.equal(response.json().error.code, "LOGIN_REQUIRED");
  }
});

test("认证接口与健康检查必须放行，否则永远登不进去", async (context) => {
  const { app, root } = await makeApp();
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const health = await app.inject({ method: "GET", url: "/api/health" });
  assert.equal(health.statusCode, 200);

  const status = await app.inject({ method: "GET", url: "/api/auth/status" });
  assert.equal(status.statusCode, 200);
  const body = status.json();
  assert.equal(body.login.required, true);
  assert.equal(body.login.authenticated, false);

  // 登录接口本身不能被门禁拦住（它就是用来过门禁的）。
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { code: "", anonymousId: "anon-device-0001" }
  });
  assert.equal(login.statusCode, 200);
  assert.ok(login.json().token);
});

test("未知的新接口默认受保护（默认拒绝，而不是默认放行）", async (context) => {
  const { app, root } = await makeApp();
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  // 这条是在防「将来加接口忘了加鉴权」——那等于全库裸奔。
  const response = await app.inject({
    method: "GET",
    url: "/api/some-future-endpoint"
  });
  assert.equal(response.statusCode, 401);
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
  assert.equal(response.json().error.code, "LOGIN_REQUIRED");
});

test("静态资源与图片不受门禁影响，页面壳要能先加载出来", async (context) => {
  const { app, root } = await makeApp();
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  for (const url of ["/", "/assets/index.js", "/uploads/a.png"]) {
    const response = await app.inject({ method: "GET", url });
    // 不要求 200（这些文件不存在），只要求**不是**门禁造成的 401。
    assert.notEqual(
      response.statusCode,
      401,
      `${url} 不应被门禁拦截`
    );
  }
});

test("管理后台走自己的口令，不受登录门禁拦截", async (context) => {
  const { app, root } = await makeApp();
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  // 否则会死锁：管理员还没登录小程序，却看不到「请输入管理口令」这一步。
  const response = await app.inject({ method: "GET", url: "/api/admin/status" });
  assert.equal(response.statusCode, 200);
});

test("拿到会话后即可正常访问业务接口", async (context) => {
  const { app, root } = await makeApp();
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { code: "", anonymousId: "anon-device-0002" }
  });
  const token = login.json().token as string;
  assert.ok(token);

  const items = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(items.statusCode, 200);

  const status = await app.inject({
    method: "GET",
    url: "/api/auth/status",
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(status.json().login.authenticated, true);
});

test("无效令牌仍然被拒（会话过期后重新登录）", async (context) => {
  const { app, root } = await makeApp();
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const response = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: { authorization: "Bearer not-a-real-token" }
  });
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "LOGIN_REQUIRED");
});

test("关闭门禁后未登录也能读写（仅本地调试用）", async (context) => {
  const { app, root } = await makeApp({ loginRequired: false });
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const response = await app.inject({ method: "GET", url: "/api/items" });
  assert.equal(response.statusCode, 200);
});
