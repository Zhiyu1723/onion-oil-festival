import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createAuthService,
  type WechatFetch
} from "../src/auth.js";
import { openDatabase, type AppDatabase } from "../src/db.js";
import { buildServer } from "../src/server.js";

const CREDENTIALS = {
  WX_APPID: "wx402abea91de47921",
  WX_APPSECRET: "test-app-secret"
};

function workspace() {
  const root = mkdtempSync(path.join(os.tmpdir(), "guixun-wechat-"));
  return { root, databasePath: path.join(root, "test.sqlite") };
}

/** 记录调用参数并返回指定响应体的假 fetch。 */
function stubFetch(
  payload: unknown,
  options: { ok?: boolean; status?: number } = {}
) {
  const calls: URL[] = [];
  const impl: WechatFetch = async (input) => {
    calls.push(input instanceof URL ? input : new URL(String(input)));
    return {
      ok: options.ok ?? true,
      status: options.status ?? 200,
      json: async () => payload
    };
  };
  return { impl, calls };
}

function insertAnonymousItem(
  database: AppDatabase,
  itemId: string,
  anonymousId: string
): void {
  const now = new Date().toISOString();
  database
    .prepare(
      `
      INSERT INTO items (
        id, owner_user_id, type, title, category, location, occurred_at,
        description, contact_owner, status, created_at, updated_at
      ) VALUES (?, ?, 'lost', ?, '其他', ?, ?, ?, ?, 'open', ?, ?)
      `
    )
    .run(
      itemId,
      anonymousId,
      "匿名身份发布的物品",
      "一教 101",
      now,
      "这是匿名身份发布的一段公开描述文字，用于验证迁移。",
      "13800000000",
      now,
      now
    );
}

test("真实微信登录：用 code 换 openid 并签发非开发模式会话", async (context) => {
  const space = workspace();
  const database = openDatabase(space.databasePath);
  const stub = stubFetch({ openid: "o-real-openid-123", session_key: "sk" });
  const auth = createAuthService(database, CREDENTIALS, stub.impl);

  context.after(() => {
    database.close();
    rmSync(space.root, { recursive: true, force: true });
  });

  assert.equal(auth.wechatEnabled, true, "凭据齐全时应启用微信登录");

  const identity = await auth.login("the-js-code", null);

  assert.equal(identity.openid, "o-real-openid-123");
  assert.equal(identity.development, false, "真实登录不应标记为开发模式");
  assert.match(identity.token, /^[a-f0-9]{64}$/);

  // 请求应当打到 code2Session，并带上完整参数。
  assert.equal(stub.calls.length, 1);
  const url = stub.calls[0];
  assert.ok(url, "应当恰好发起一次 code2Session 请求");
  assert.equal(
    url.origin + url.pathname,
    "https://api.weixin.qq.com/sns/jscode2session"
  );
  assert.equal(url.searchParams.get("appid"), CREDENTIALS.WX_APPID);
  assert.equal(url.searchParams.get("secret"), CREDENTIALS.WX_APPSECRET);
  assert.equal(url.searchParams.get("js_code"), "the-js-code");
  assert.equal(url.searchParams.get("grant_type"), "authorization_code");

  // 会话可以用令牌解析回同一个用户。
  assert.equal(auth.resolveToken(identity.token), identity.userId);

  // 同一个 openid 再次登录应复用同一个用户，而不是新建。
  const again = await auth.login("another-js-code", null);
  assert.equal(again.userId, identity.userId, "同一个 openid 应复用用户");
  assert.notEqual(again.token, identity.token, "每次登录应签发新令牌");
});

test("真实微信登录：匿名身份的历史数据迁移到 openid 身份", async (context) => {
  const space = workspace();
  const database = openDatabase(space.databasePath);
  const stub = stubFetch({ openid: "o-real-openid-456" });
  const auth = createAuthService(database, CREDENTIALS, stub.impl);

  context.after(() => {
    database.close();
    rmSync(space.root, { recursive: true, force: true });
  });

  const anonymousId = "anon-device-wechat-1";
  insertAnonymousItem(database, "item-anon-1", anonymousId);

  const identity = await auth.login("js-code", anonymousId);

  const owner = database
    .prepare("SELECT owner_user_id AS ownerUserId FROM items WHERE id = ?")
    .get("item-anon-1") as { ownerUserId: string };
  assert.equal(
    owner.ownerUserId,
    identity.userId,
    "匿名身份发布的信息应迁移到 openid 身份"
  );

  // 迁移完成后，匿名身份不再拥有任何数据。
  const remaining = database
    .prepare("SELECT COUNT(*) AS total FROM items WHERE owner_user_id = ?")
    .get(anonymousId) as { total: number };
  assert.equal(Number(remaining.total), 0);
});

test("真实微信登录：上游失败时抛出可读错误且不签发会话", async (context) => {
  const space = workspace();
  const database = openDatabase(space.databasePath);
  context.after(() => {
    database.close();
    rmSync(space.root, { recursive: true, force: true });
  });

  // 微信以 errcode 报错（例如 code 已被使用）。
  const errcode = createAuthService(
    database,
    CREDENTIALS,
    stubFetch({ errcode: 40163, errmsg: "code been used" }).impl
  );
  await assert.rejects(
    () => errcode.login("used-code", null),
    /40163/,
    "应把微信的 errcode 带进错误信息，便于排查"
  );
  assert.equal(
    (database.prepare("SELECT COUNT(*) AS total FROM sessions").get() as {
      total: number;
    }).total,
    0,
    "上游失败时不应留下会话"
  );

  // 上游返回非 2xx。
  const http = createAuthService(
    database,
    CREDENTIALS,
    stubFetch({}, { ok: false, status: 502 }).impl
  );
  await assert.rejects(() => http.login("code", null), /502/);

  // 上游返回成功但没有 openid。
  const noOpenId = createAuthService(
    database,
    CREDENTIALS,
    stubFetch({ session_key: "sk" }).impl
  );
  await assert.rejects(() => noOpenId.login("code", null), /没有返回 openid/);
});

test("真实微信登录：凭据缺失时回落开发模式且不调用微信", async (context) => {
  const space = workspace();
  const database = openDatabase(space.databasePath);
  const stub = stubFetch({ openid: "should-not-be-used" });
  // 只给 AppID，没有 AppSecret。
  const auth = createAuthService(
    database,
    { WX_APPID: CREDENTIALS.WX_APPID },
    stub.impl
  );

  context.after(() => {
    database.close();
    rmSync(space.root, { recursive: true, force: true });
  });

  assert.equal(auth.wechatEnabled, false);
  const identity = await auth.login("code", "anon-device-fallback");
  assert.equal(identity.development, true);
  assert.equal(stub.calls.length, 0, "开发模式不应请求微信接口");

  // 同一设备稳定得到同一身份。
  const repeated = await auth.login("another-code", "anon-device-fallback");
  assert.equal(repeated.userId, identity.userId);
});

test("登录接口：微信上游失败时返回 502 且不泄漏内部细节", async (context) => {
  const space = workspace();
  // 让接口用「已配置微信登录」的失败实现，模拟拿到 AppSecret 后的真实故障。
  const database = openDatabase(space.databasePath);
  const failingAuth = createAuthService(
    database,
    CREDENTIALS,
    stubFetch({ errcode: 40029, errmsg: "invalid code" }).impl
  );

  const app = await buildServer({
    databasePath: space.databasePath,
    uploadsDir: path.join(space.root, "uploads"),
    webDistDir: path.join(space.root, "web"),
    seed: false,
    auth: failingAuth
  });

  context.after(async () => {
    await app.close();
    // 注入用的句柄由本测试自己持有，必须先关掉再删目录，
    // 否则 Windows 上 sqlite 文件仍被占用，rmSync 会报 EPERM。
    database.close();
    rmSync(space.root, { recursive: true, force: true });
  });

  // 状态探测应当表明已启用真实微信登录。
  const status = await app.inject({ method: "GET", url: "/api/auth/status" });
  assert.equal(status.json().wechatLogin, true);
  assert.equal(status.json().mode, "wechat");

  // 缺 code：属于客户端错误。
  const noCode = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { code: "" }
  });
  assert.equal(noCode.statusCode, 400);

  // 上游失败：502 + 稳定错误码，且响应体不含 openid/appid/errcode 细节。
  const failed = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { code: "expired-code" }
  });
  assert.equal(failed.statusCode, 502);
  assert.equal(failed.json().error.code, "WECHAT_LOGIN_FAILED");

  const raw = failed.body;
  for (const secret of ["40029", "invalid code", CREDENTIALS.WX_APPSECRET]) {
    assert.equal(
      raw.includes(secret),
      false,
      `响应不应包含内部细节：${secret}`
    );
  }
});
