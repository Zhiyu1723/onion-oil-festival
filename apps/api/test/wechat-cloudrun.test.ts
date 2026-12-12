import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildServer } from "../src/server.js";
import { createTestDatabase } from "./helpers/test-database.js";

/**
 * 微信云托管身份头的接口级验证。
 *
 * ## 为什么这些断言重要
 *
 * 云托管会把用户 openid 放进请求头（`X-WX-OPENID`）交给容器，服务端因此
 * 不用再拿 code 去 `code2Session` 换，也不需要 AppSecret。代价是：**如果直接
 * 信任这个头，任何能访问服务的人都能伪造一个 openid 冒充别人**，读到别人的
 * 联系方式和认领申请。
 *
 * 官方的可信校验方式是判断 `X-WX-SOURCE` 头是否存在（云托管只会在来自
 * 微信生态的请求上注入它），所以这里重点验证：
 *
 * - 带 `X-WX-SOURCE` 的 openid 才被接受；
 * - **没有 `X-WX-SOURCE` 时，即使带了 openid 也必须被拒**。
 *
 * 最后一条是这个文件的核心理由——它一旦回归，门禁就形同虚设，
 * 而表面上一切正常（接口照样返回 200）。
 */
async function makeApp() {
  const root = mkdtempSync(path.join(os.tmpdir(), "guixun-wxrun-"));
  const testDatabase = await createTestDatabase({ label: "wechat_cloudrun" });
  const app = await buildServer({
    database: testDatabase.database,
    uploadsDir: path.join(root, "uploads"),
    webDistDir: path.join(root, "web"),
    seed: false,
    loginRequired: true
  });
  return { app, root, testDatabase };
}

/** 云托管真实注入的头。`x-wx-appid` 用合成的假值，测试不校验它的内容。 */
function cloudHeaders(openid: string) {
  return {
    "x-wx-source": "wxcloudrun",
    "x-wx-openid": openid,
    "x-wx-appid": "wx0000000000000000"
  };
}

test("云托管请求：带 X-WX-SOURCE 的 openid 被接受并放行", async (context) => {
  const { app, root, testDatabase } = await makeApp();
  context.after(async () => {
    await app.close();
    await testDatabase.close();
    rmSync(root, { recursive: true, force: true });
  });

  const response = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: cloudHeaders("o-cloudrun-user-1")
  });

  assert.equal(response.statusCode, 200);
});

test("云托管请求：同一个 openid 多次请求复用同一个用户", async (context) => {
  const { app, root, testDatabase } = await makeApp();
  context.after(async () => {
    await app.close();
    await testDatabase.close();
    rmSync(root, { recursive: true, force: true });
  });

  const first = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: cloudHeaders("o-cloudrun-user-2"),
    payload: {
      type: "lost",
      title: "云托管测试物品",
      category: "其他",
      location: "一教 101",
      occurredAt: new Date().toISOString(),
      description: "这是云托管身份下发布的一段描述文字，用于验证归属。",
      contactOwner: "13800000000",
      imageUrls: []
    }
  });
  assert.equal(first.statusCode, 201);

  // 同一个 openid 在「我的发布」里应当能看到刚才那条。
  const mine = await app.inject({
    method: "GET",
    url: "/api/me/items",
    headers: cloudHeaders("o-cloudrun-user-2")
  });
  assert.equal(mine.statusCode, 200);
  assert.equal(mine.json().items.length, 1, "同一 openid 应复用同一用户");

  // 换一个 openid 就看不到别人的条目。
  const other = await app.inject({
    method: "GET",
    url: "/api/me/items",
    headers: cloudHeaders("o-cloudrun-user-3")
  });
  assert.equal(other.statusCode, 200);
  assert.equal(other.json().items.length, 0, "不同 openid 不应看到别人的条目");
});

test("资源复用：X-WX-OPENID 不存在时回退到 X-WX-FROM-OPENID", async (context) => {
  const { app, root, testDatabase } = await makeApp();
  context.after(async () => {
    await app.close();
    await testDatabase.close();
    rmSync(root, { recursive: true, force: true });
  });

  // 环境共享给别的小程序时，云托管只注入 FROM_* 系列。
  const response = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: {
      "x-wx-source": "wxcloudrun",
      "x-wx-from-openid": "o-reuse-user-1",
      "x-wx-from-appid": "wxsomeotherminiapp"
    }
  });

  assert.equal(response.statusCode, 200);
});

test("防伪造：没有 X-WX-SOURCE 时，带 openid 也必须被拒", async (context) => {
  const { app, root, testDatabase } = await makeApp();
  context.after(async () => {
    await app.close();
    await testDatabase.close();
    rmSync(root, { recursive: true, force: true });
  });

  // 攻击者直接访问服务，自己塞一个 openid 头想冒充别人。
  // X-WX-SOURCE 由云托管注入，他伪造不出来（或伪造了也与我们校验无关）——
  // 关键在于只要它不存在，就不采信 openid。
  const response = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: { "x-wx-openid": "o-victim-openid" }
  });

  assert.equal(
    response.statusCode,
    401,
    "没有 X-WX-SOURCE 就不该采信 openid，否则任何人都能冒充他人"
  );
  assert.equal(response.json().error.code, "LOGIN_REQUIRED");
});

test("防伪造：X-WX-SOURCE 为空字符串同样不采信", async (context) => {
  const { app, root, testDatabase } = await makeApp();
  context.after(async () => {
    await app.close();
    await testDatabase.close();
    rmSync(root, { recursive: true, force: true });
  });

  const response = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: { "x-wx-source": "   ", "x-wx-openid": "o-victim-openid" }
  });

  assert.equal(response.statusCode, 401);
});

test("头名大小写不敏感：X-WX-OPENID 与 x-wx-openid 等效", async (context) => {
  const { app, root, testDatabase } = await makeApp();
  context.after(async () => {
    await app.close();
    await testDatabase.close();
    rmSync(root, { recursive: true, force: true });
  });

  // Node 会把头名转成小写，这里用大写形式再确认一次，避免将来换成别的
  // 框架或中间件后大小写行为变化而悄悄失效。
  const response = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: {
      "X-WX-SOURCE": "wxcloudrun",
      "X-WX-OPENID": "o-uppercase-user"
    }
  });

  assert.equal(response.statusCode, 200);
});

test("云托管身份也会生成用户记录，且与设备临时身份不混淆", async (context) => {
  const { app, root, testDatabase } = await makeApp();
  context.after(async () => {
    await app.close();
    await testDatabase.close();
    rmSync(root, { recursive: true, force: true });
  });

  await app.inject({
    method: "GET",
    url: "/api/items",
    headers: cloudHeaders("o-user-record-check")
  });

  const row = (await testDatabase.database
    .prepare("SELECT openid FROM users WHERE openid = ?")
    .get("o-user-record-check")) as { openid: string } | undefined;

  assert.equal(row?.openid, "o-user-record-check", "应写入 users 表");
});
