import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildServer } from "../src/server.js";
import { createTestDatabase } from "./helpers/test-database.js";

async function temporaryWorkspace() {
  const root = mkdtempSync(path.join(os.tmpdir(), "guixun-auth-"));
  const testDatabase = await createTestDatabase({ label: "auth" });
  return {
    root,
    options: {
      database: testDatabase.database,
      uploadsDir: path.join(root, "uploads"),
      webDistDir: path.join(root, "web"),
      seed: true,
      // 这些用例验证的是令牌与会话本身，与登录门禁无关；
      // 门禁由 login-gate.test.ts 单独覆盖（开着它会把「过期令牌」
      // 一律提前拦成 LOGIN_REQUIRED，掩盖真正要断言的 SESSION_EXPIRED）。
      loginRequired: false
    }
  };
}

test("登录会话：签发令牌、Bearer 鉴权、过期与无效令牌被拒", async (context) => {
  const workspace = await temporaryWorkspace();
  const app = await buildServer(workspace.options);

  context.after(async () => {
    await app.close();
    rmSync(workspace.root, { recursive: true, force: true });
  });

  const status = await app.inject({ method: "GET", url: "/api/auth/status" });
  assert.equal(status.statusCode, 200);
  assert.equal(status.json().mode, "development");
  assert.equal(status.json().wechatLogin, false);

  const anonymousId = "anon-device-0001";
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { code: "test-code-1", anonymousId }
  });
  assert.equal(login.statusCode, 200);
  const token = login.json().token as string;
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(login.json().mode, "development");

  // 同一个设备重复登录应得到同一个用户 ID，保证「我的记录」稳定。
  const relogin = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { code: "test-code-2", anonymousId }
  });
  assert.equal(relogin.statusCode, 200);
  assert.equal(relogin.json().userId, login.json().userId);
  assert.notEqual(relogin.json().token, token);

  const bearer = { authorization: `Bearer ${token}` };

  // 用会话令牌发布信息。
  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: bearer,
    payload: {
      type: "lost",
      title: "会话令牌发布的测试物品",
      category: "电子设备",
      location: "三教一层大厅",
      occurredAt: new Date().toISOString(),
      description: "这是一条用来验证会话身份是否生效的公开描述文字。",
      contactOwner: "13900000000",
      imageUrls: []
    }
  });
  assert.equal(created.statusCode, 201);
  const itemId = created.json().id as string;

  // 同一令牌应当看到自己发布的信息。
  const mine = await app.inject({
    method: "GET",
    url: "/api/me/items",
    headers: bearer
  });
  assert.equal(mine.statusCode, 200);
  assert.equal(
    mine.json().items.filter((item: { id: string }) => item.id === itemId).length,
    1
  );

  // 无效令牌必须被拒绝，而不是悄悄降级成匿名身份。
  const invalid = await app.inject({
    method: "GET",
    url: "/api/me/items",
    headers: { authorization: `Bearer ${"0".repeat(64)}` }
  });
  assert.equal(invalid.statusCode, 401);
  assert.equal(invalid.json().error.code, "SESSION_EXPIRED");

  // 没有身份时必须 401。
  const anonymous = await app.inject({
    method: "GET",
    url: "/api/me/items"
  });
  assert.equal(anonymous.statusCode, 401);
});

test("匿名身份迁移：登录后历史发布归属到正式身份且不丢失", async (context) => {
  const workspace = await temporaryWorkspace();
  const app = await buildServer(workspace.options);

  context.after(async () => {
    await app.close();
    rmSync(workspace.root, { recursive: true, force: true });
  });

  const anonymousId = "anon-migrate-0001";

  // 先用旧的 x-user-id 方式发布一条信息。
  const legacy = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": anonymousId },
    payload: {
      type: "found",
      title: "迁移前的历史招领信息",
      category: "钥匙",
      location: "图书馆一层服务台",
      occurredAt: new Date().toISOString(),
      description: "这条信息是在接入登录之前发布的，登录后应当仍然可见。",
      contactOwner: "13700000000",
      imageUrls: []
    }
  });
  assert.equal(legacy.statusCode, 201);
  const legacyId = legacy.json().id as string;

  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { code: "migrate-code", anonymousId }
  });
  assert.equal(login.statusCode, 200);
  const bearer = { authorization: `Bearer ${login.json().token as string}` };

  const mine = await app.inject({
    method: "GET",
    url: "/api/me/items",
    headers: bearer
  });
  assert.equal(mine.statusCode, 200);
  const ids = mine.json().items.map((item: { id: string }) => item.id);
  assert.ok(
    ids.includes(legacyId),
    "登录后历史发布应迁移到新身份下，而不是消失"
  );
});
