import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createAuthService,
  type WechatFetch
} from "../src/auth.js";
import { type AppDatabase } from "../src/db.js";
import { buildServer } from "../src/server.js";
import { createTestDatabase } from "./helpers/test-database.js";

/**
 * 测试用凭据。
 *
 * AppID 是**合成的假值**（格式与真实一致：`wx` + 16 位十六进制）。
 * 测试只校验「URL 里带上了哪个 appid」，比对的是同一个常量，所以假值完全够用，
 * 没必要把与真实账号绑定的标识散落到测试代码里 —— 公开或提交时要逐个清。
 */
const CREDENTIALS = {
  WX_APPID: "wx0000000000000000",
  WX_APPSECRET: "test-app-secret"
};

/**
 * 测试用工作区。
 *
 * 数据库已从 SQLite 内存库改为真实 MySQL，因此这里除了临时目录
 * 还要建一个独立库（库名带唯一后缀，避免并行测试互相干扰）。
 */
async function workspace() {
  const root = mkdtempSync(path.join(os.tmpdir(), "guixun-wechat-"));
  const testDatabase = await createTestDatabase({ label: "wechat_login" });
  return {
    root,
    database: testDatabase.database,
    /** 关闭连接池。不调用的话 Node 进程不会退出。 */
    closeDatabase: testDatabase.close
  };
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

async function insertAnonymousItem(
  database: AppDatabase,
  itemId: string,
  anonymousId: string
): Promise<void> {
  const now = new Date().toISOString();
  await database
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
  const space = await workspace();
  const database = space.database;
  const stub = stubFetch({ openid: "o-real-openid-123", session_key: "sk" });
  const auth = createAuthService(database, CREDENTIALS, stub.impl);

  context.after(async () => {
    await space.closeDatabase();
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
  assert.equal(await auth.resolveToken(identity.token), identity.userId);

  // 同一个 openid 再次登录应复用同一个用户，而不是新建。
  const again = await auth.login("another-js-code", null);
  assert.equal(again.userId, identity.userId, "同一个 openid 应复用用户");
  assert.notEqual(again.token, identity.token, "每次登录应签发新令牌");
});

test("真实微信登录：匿名身份的历史数据迁移到 openid 身份", async (context) => {
  const space = await workspace();
  const database = space.database;
  const stub = stubFetch({ openid: "o-real-openid-456" });
  const auth = createAuthService(database, CREDENTIALS, stub.impl);

  context.after(async () => {
    await space.closeDatabase();
    rmSync(space.root, { recursive: true, force: true });
  });

  const anonymousId = "anon-device-000001";
  await insertAnonymousItem(database, "item-anon-migrate", anonymousId);

  const identity = await auth.login("js-code", anonymousId);

  const migrated = (await database
    .prepare("SELECT owner_user_id AS ownerUserId FROM items WHERE id = ?")
    .get("item-anon-migrate")) as { ownerUserId: string } | undefined;
  assert.equal(
    migrated?.ownerUserId,
    identity.userId,
    "匿名身份发布的条目应归属到登录身份"
  );
});

test("微信登录失败：errcode 应转成可读错误且不签发会话", async (context) => {
  const space = await workspace();
  const database = space.database;

  context.after(async () => {
    await space.closeDatabase();
    rmSync(space.root, { recursive: true, force: true });
  });

  const stub = stubFetch({ errcode: 40029, errmsg: "invalid code" });
  const auth = createAuthService(database, CREDENTIALS, stub.impl);

  await assert.rejects(
    () => auth.login("bad-code", null),
    /微信登录失败（40029）/
  );

  const sessions = (await database
    .prepare("SELECT COUNT(*) AS count FROM sessions")
    .get()) as { count: number };
  assert.equal(Number(sessions.count), 0, "登录失败不应留下会话");
});

test("微信登录异常：缺少 openid 时应报错", async (context) => {
  const space = await workspace();
  const database = space.database;

  context.after(async () => {
    await space.closeDatabase();
    rmSync(space.root, { recursive: true, force: true });
  });

  const stub = stubFetch({ session_key: "sk" });
  const auth = createAuthService(database, CREDENTIALS, stub.impl);

  await assert.rejects(() => auth.login("code", null), /没有返回 openid/);
});

test("微信登录异常：HTTP 非 2xx 应报错", async (context) => {
  const space = await workspace();
  const database = space.database;

  context.after(async () => {
    await space.closeDatabase();
    rmSync(space.root, { recursive: true, force: true });
  });

  const stub = stubFetch({}, { ok: false, status: 502 });
  const auth = createAuthService(database, CREDENTIALS, stub.impl);

  await assert.rejects(() => auth.login("code", null), /微信登录服务返回 502/);
});

test("开发模式回退：缺少凭据时用设备身份派生稳定会话", async (context) => {
  const space = await workspace();
  const database = space.database;

  context.after(async () => {
    await space.closeDatabase();
    rmSync(space.root, { recursive: true, force: true });
  });

  const stub = stubFetch({});
  const auth = createAuthService(database, {}, stub.impl);

  assert.equal(auth.wechatEnabled, false, "缺凭据时不应启用真实登录");

  const first = await auth.login("code-a", "anon-device-000002");
  const second = await auth.login("code-b", "anon-device-000002");

  assert.equal(first.development, true);
  assert.equal(first.openid, second.openid, "同一设备应派生同一身份");
  assert.equal(stub.calls.length, 0, "开发模式不应调用 code2Session");
});

test("会话接口：过期令牌会被拒绝并清理", async (context) => {
  const space = await workspace();
  const database = space.database;
  const auth = createAuthService(database, {}, stubFetch({}).impl);

  context.after(async () => {
    await space.closeDatabase();
    rmSync(space.root, { recursive: true, force: true });
  });

  const identity = await auth.login("code", "anon-device-000003");

  // 把会话直接改成已过期，验证过期分支。
  await database
    .prepare("UPDATE sessions SET expires_at = ? WHERE token = ?")
    .run(new Date(Date.now() - 1000).toISOString(), identity.token);

  assert.equal(await auth.resolveToken(identity.token), null, "过期令牌应无效");

  const removed = await auth.purgeExpiredSessions();
  assert.equal(removed, 0, "过期令牌在解析时已被删除，这里应无残留");
});

test("登录接口：通过 /api/auth/login 建立会话后门禁放行", async (context) => {
  const space = await workspace();
  const app = await buildServer({
    database: space.database,
    uploadsDir: path.join(space.root, "uploads"),
    webDistDir: path.join(space.root, "web"),
    seed: false,
    loginRequired: true
  });

  context.after(async () => {
    await app.close();
    await space.closeDatabase();
    rmSync(space.root, { recursive: true, force: true });
  });

  // 未登录时受门禁拦截。
  const blocked = await app.inject({ method: "GET", url: "/api/items" });
  assert.equal(blocked.statusCode, 401);

  // 建立会话。
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { code: "js-code", anonymousId: "anon-device-000004" }
  });
  assert.equal(login.statusCode, 200);
  const token = login.json().token as string;
  assert.ok(token, "登录应返回令牌");

  // 带令牌后应放行。
  const allowed = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(allowed.statusCode, 200);
});
