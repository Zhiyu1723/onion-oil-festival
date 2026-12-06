import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  NFC_TAG_URI_BASE,
  buildNfcTagUri,
  createNfcSchemeService,
  tagTokenFromUri,
  type NfcSchemeService
} from "../src/nfc.js";
import { buildServer } from "../src/server.js";
import { createTestDatabase } from "./helpers/test-database.js";

function fakeSchemes(configured = true): NfcSchemeService {
  let generation = 0;
  return {
    configured,
    configurationMessage: configured ? "测试 NFC 已配置" : "测试 NFC 未配置",
    async generate(token) {
      if (!configured) throw new Error("未配置时不应调用 generate");
      generation += 1;
      return `weixin://dl/business/?t=test-${generation}-${encodeURIComponent(token)}`;
    }
  };
}

const assetInput = {
  name: "紫色保温杯",
  category: "其他",
  description: "杯盖有一圈银色纹路，杯底贴着星星贴纸。",
  imageUrl: null
};

const foundInput = {
  type: "found",
  title: "客户端试图篡改的名称",
  category: "钥匙",
  location: "图书馆南门服务台",
  occurredAt: new Date().toISOString(),
  description: "我在南门服务台拾到，已交给值班老师暂存。",
  contactOwner: "finder@example.edu.cn",
  imageUrls: [],
  latitude: null,
  longitude: null
};

test("NFC 物品到招领闭环：写入、权限、关联、防重复、找回与解绑", async (context) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "guixun-nfc-"));
  const testDatabase = await createTestDatabase({ label: "nfc_flow" });
  const app = await buildServer({
    database: testDatabase.database,
    uploadsDir: path.join(root, "uploads"),
    webDistDir: path.join(root, "web"),
    seed: false,
    loginRequired: false,
    nfcSchemes: fakeSchemes()
  });
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const owner = { "x-user-id": "nfc-owner-0001" };
  const finder = { "x-user-id": "nfc-finder-0001" };
  const other = { "x-user-id": "nfc-other-0001" };

  const created = await app.inject({
    method: "POST",
    url: "/api/nfc-assets",
    headers: owner,
    payload: assetInput
  });
  assert.equal(created.statusCode, 201);
  const assetId = created.json().asset.id as string;
  const token = created.json().writePayload.token as string;
  let scheme = created.json().writePayload.scheme as string;
  assert.match(token, /^gxf_[A-Za-z0-9_-]{43}$/);
  assert.ok(scheme.includes(encodeURIComponent(token)));
  assert.equal(created.json().writePayload.aarPackage, "com.tencent.mm");
  assert.equal(created.json().asset.writeState, "pending");
  assert.equal("ownerUserId" in created.json().asset, false);
  assert.equal("tagToken" in created.json().asset, false);

  const forbidden = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${assetId}/write-payload`,
    headers: other
  });
  assert.equal(forbidden.statusCode, 403);

  const confirmed = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${assetId}/confirm-write`,
    headers: owner,
    payload: { token }
  });
  assert.equal(confirmed.statusCode, 200);
  assert.equal(confirmed.json().asset.writeState, "written");
  assert.ok(confirmed.json().asset.lastWrittenAt);

  // 重写标签时**不能**换掉 launch_scheme：它就是读卡时查物品的键，
  // 换掉会让已经贴在物品上的那张标签立刻解析不出来。
  // 降级链接里只有随机凭证、没有任何会过期的内容，所以稳定优先。
  const refreshed = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${assetId}/write-payload?refresh=1`,
    headers: owner
  });
  assert.equal(refreshed.statusCode, 200);
  assert.equal(
    refreshed.json().scheme,
    scheme,
    "已写卡的标签必须原样返回，不能被换成新的 Scheme"
  );
  const afterRefresh = await app.inject({
    method: "GET",
    url: `/api/me/nfc-assets/${assetId}`,
    headers: owner
  });
  assert.equal(afterRefresh.json().asset.writeState, "written");
  const confirmedAgain = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${assetId}/confirm-write`,
    headers: owner,
    payload: { token }
  });
  assert.equal(confirmedAgain.statusCode, 200);

  const edited = await app.inject({
    method: "PUT",
    url: `/api/me/nfc-assets/${assetId}`,
    headers: owner,
    payload: { ...assetInput, name: "紫色保温杯（蓝色挂绳）" }
  });
  assert.equal(edited.statusCode, 200);

  const resolved = await app.inject({
    method: "GET",
    url: `/api/nfc/resolve?token=${encodeURIComponent(token)}`,
    headers: finder
  });
  assert.equal(resolved.statusCode, 200);
  assert.equal(resolved.json().asset.name, "紫色保温杯（蓝色挂绳）");
  assert.equal(resolved.json().tagToken, token);
  assert.equal("ownerUserId" in resolved.json().asset, false);

  const byScheme = await app.inject({
    method: "GET",
    url: `/api/nfc/resolve?scheme=${encodeURIComponent(scheme)}`,
    headers: finder
  });
  assert.equal(byScheme.statusCode, 200);
  assert.equal(byScheme.json().asset.id, assetId);

  const ownFound = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: owner,
    payload: { ...foundInput, nfcToken: token }
  });
  assert.equal(ownFound.statusCode, 400);
  assert.equal(ownFound.json().error.code, "NFC_OWNER_CANNOT_FOUND");

  const found = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: finder,
    payload: { ...foundInput, nfcToken: token }
  });
  assert.equal(found.statusCode, 201);
  const itemId = found.json().id as string;
  assert.equal(found.json().title, "紫色保温杯（蓝色挂绳）");
  assert.equal(found.json().category, "其他");
  assert.ok(found.json().description.includes(assetInput.description));
  assert.ok(found.json().description.includes("拾获者补充"));

  const duplicate = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: finder,
    payload: { ...foundInput, nfcToken: token }
  });
  assert.equal(duplicate.statusCode, 409);
  assert.equal(duplicate.json().error.code, "NFC_FOUND_DUPLICATE");

  const ownerAssets = await app.inject({
    method: "GET",
    url: "/api/me/nfc-assets",
    headers: owner
  });
  assert.equal(ownerAssets.statusCode, 200);
  const managed = ownerAssets.json().assets[0];
  assert.equal(managed.status, "found");
  assert.equal(managed.foundItems.length, 1);
  assert.equal(managed.foundItems[0].id, itemId);
  assert.equal("tagToken" in managed, false);
  assert.equal("launchScheme" in managed, false);

  const returned = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${assetId}/status`,
    headers: owner,
    payload: { status: "returned" }
  });
  assert.equal(returned.statusCode, 200);

  const afterReturned = await app.inject({
    method: "GET",
    url: `/api/nfc/resolve?token=${encodeURIComponent(token)}`,
    headers: other
  });
  assert.equal(afterReturned.statusCode, 409);

  const removed = await app.inject({
    method: "DELETE",
    url: `/api/me/nfc-assets/${assetId}`,
    headers: owner
  });
  assert.equal(removed.statusCode, 200);

  const afterDelete = await app.inject({
    method: "GET",
    url: `/api/nfc/resolve?token=${encodeURIComponent(token)}`,
    headers: other
  });
  assert.equal(afterDelete.statusCode, 404);

  // 解绑不删除拾获者已经发布的公开帖子，只解除关联。
  const existingItem = await app.inject({
    method: "GET",
    url: `/api/items/${itemId}`,
    headers: finder
  });
  assert.equal(existingItem.statusCode, 200);
  const link = await testDatabase.database
    .prepare("SELECT nfc_asset_id AS assetId FROM items WHERE id = ?")
    .get(itemId) as { assetId: string | null };
  assert.equal(link.assetId, null);
});

/**
 * 这一条**故意不传 `nfcSchemes`**，让服务端像线上那样自己从环境变量创建，
 * 并把三个环境变量清空。上面所有的降级测试都用了假的 scheme 服务，
 * 覆盖不到「真实调用链在没配置时会怎样」——而这正是线上唯一的形态。
 */
test("不传 nfcSchemes、环境也没配时，走真实调用链仍能完成写卡与读卡", async (context) => {
  const saved = {
    WX_APPID: process.env.WX_APPID,
    WX_APPSECRET: process.env.WX_APPSECRET,
    WX_NFC_MODEL_ID: process.env.WX_NFC_MODEL_ID
  };
  delete process.env.WX_NFC_MODEL_ID;
  delete process.env.WX_APPSECRET;
  delete process.env.WX_APPID;
  context.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const root = mkdtempSync(path.join(os.tmpdir(), "guixun-nfc-real-"));
  const testDatabase = await createTestDatabase({ label: "nfc_real_default" });
  const app = await buildServer({
    database: testDatabase.database,
    uploadsDir: path.join(root, "uploads"),
    webDistDir: path.join(root, "web"),
    seed: false,
    loginRequired: false
    // 刻意不传 nfcSchemes
  });
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const headers = { "x-user-id": "nfc-owner-real" };

  // 能力状态接口应先如实报告「未配置」。
  const status = await app.inject({ method: "GET", url: "/api/nfc/status", headers });
  assert.equal(status.statusCode, 200);
  assert.equal(status.json().configured, false);
  assert.equal(status.json().aarPackage, "com.tencent.mm");

  const created = await app.inject({
    method: "POST",
    url: "/api/nfc-assets",
    headers,
    payload: assetInput
  });
  assert.equal(created.statusCode, 201, "没配 model_id 也必须能录入物品");
  const id = created.json().asset.id as string;
  const token = created.json().writePayload.token as string;
  const scheme = created.json().writePayload.scheme as string;
  assert.equal(created.json().configuration.configured, false);
  assert.ok(scheme.startsWith(`${NFC_TAG_URI_BASE}/t/`), `实际 ${scheme}`);

  const confirm = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${id}/confirm-write`,
    headers,
    payload: { token }
  });
  assert.equal(confirm.statusCode, 200);
  assert.equal(confirm.json().asset.writeState, "written");

  // 小程序读卡走的是 scheme 入参，这条必须通，否则读写不闭环。
  const resolved = await app.inject({
    method: "GET",
    url: `/api/nfc/resolve?scheme=${encodeURIComponent(scheme)}`,
    headers
  });
  assert.equal(resolved.statusCode, 200, "真实调用链下读卡也必须能解析");
  assert.equal(resolved.json().asset.id, id);
  assert.equal(resolved.json().tagToken, token);
});

test("未配置微信 NFC 能力时，标签仍可写入并在小程序内读取", async (context) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "guixun-nfc-off-"));
  const testDatabase = await createTestDatabase({ label: "nfc_unconfigured" });
  const app = await buildServer({
    database: testDatabase.database,
    uploadsDir: path.join(root, "uploads"),
    webDistDir: path.join(root, "web"),
    seed: false,
    loginRequired: false,
    nfcSchemes: fakeSchemes(false)
  });
  context.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const headers = { "x-user-id": "nfc-owner-offline" };
  const created = await app.inject({
    method: "POST",
    url: "/api/nfc-assets",
    headers,
    payload: assetInput
  });
  assert.equal(created.statusCode, 201);
  const id = created.json().asset.id as string;
  const token = created.json().writePayload.token as string;
  const scheme = created.json().writePayload.scheme as string;

  // 降级不等于「不能写卡」：没配 model_id 时写入的是自带凭证的普通链接。
  // 先断言「有内容」再断言「内容是什么」，这样拿不到内容时给出的是可读的失败，
  // 而不是 null.startsWith 这种把真正原因盖住的崩溃。
  assert.equal(typeof scheme, "string", `未配置时应给出可写入的链接，实际 ${JSON.stringify(scheme)}`);
  assert.ok(scheme.startsWith(`${NFC_TAG_URI_BASE}/t/`), `写入内容应为降级链接，实际 ${scheme}`);
  // 但绝不能伪装成官方 Scheme —— 那会让人以为碰一下能自动拉起小程序。
  assert.ok(!scheme.startsWith("weixin://"), "未配置时不应生成官方 Scheme");
  assert.equal(created.json().asset.hasLaunchScheme, true);

  const payload = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${id}/write-payload`,
    headers
  });
  assert.equal(payload.statusCode, 200);
  // 再取一次必须还是同一条链接；否则已经写好的标签会突然失效。
  assert.equal(payload.json().scheme, scheme);

  const confirm = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${id}/confirm-write`,
    headers,
    payload: { token }
  });
  assert.equal(confirm.statusCode, 200, "降级模式下写卡成功后应能确认");
  assert.equal(confirm.json().asset.writeState, "written");

  // 写卡后即便是「重新生成」也必须原样返回：launch_scheme 就是读卡查物品用的字段，
  // 一旦被换掉，已经贴在物品上的那张标签就再也解析不出来。
  const refreshAfterWrite = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${id}/write-payload?refresh=1`,
    headers
  });
  assert.equal(refreshAfterWrite.statusCode, 200);
  assert.equal(refreshAfterWrite.json().scheme, scheme, "已写卡的标签不能被换成别的链接");
  assert.equal(
    refreshAfterWrite.json().asset?.writeState ?? "written",
    "written",
    "取写入内容不应把已写状态退回 pending"
  );

  // 这是降级方案成立的唯一判据：写进去的链接必须能读回来。
  const resolved = await app.inject({
    method: "GET",
    url: `/api/nfc/resolve?scheme=${encodeURIComponent(scheme)}`,
    headers
  });
  assert.equal(resolved.statusCode, 200, "读卡解析应命中同一个物品");
  assert.equal(resolved.json().asset.id, id);
  assert.equal(resolved.json().tagToken, token);
});

test("标签链接：写入内容与解析出的凭证一致（读写自洽）", () => {
  const tokens = [
    "gxf_" + "A".repeat(43),
    "gxf_" + "aB0_-".repeat(8) + "abc",
    "gxf_1234567890123456789012345678901234567890123"
  ];
  for (const token of tokens) {
    const uri = buildNfcTagUri(token);
    assert.ok(uri.startsWith(`${NFC_TAG_URI_BASE}/t/`));
    assert.equal(tagTokenFromUri(uri), token, `应能从 ${uri} 解析回凭证`);
  }
  // 官方 Scheme 也必须能解析，否则两种标签混用时会读不出物品。
  const official = "weixin://dl/business/?t=gxf_" + "Z".repeat(43);
  assert.equal(tagTokenFromUri(official), "gxf_" + "Z".repeat(43));
  // 坏数据一律 null，让调用方走「不认识这张标签」的路径。
  assert.equal(tagTokenFromUri("https://nfc.guixun.local/t/"), null);
  assert.equal(tagTokenFromUri("https://example.com/whatever"), null);
});

test("generateNFCScheme 使用 NFC 专用端点并缓存 access_token", async () => {
  const calls: Array<{ url: string; body?: string }> = [];
  const service = createNfcSchemeService(
    {
      WX_APPID: "wx-test-appid",
      WX_APPSECRET: "server-secret",
      WX_NFC_MODEL_ID: "model-test-1",
      WX_NFC_ENV_VERSION: "trial"
    },
    async (url, init) => {
      calls.push({ url, body: init?.body });
      if (url.startsWith("https://api.weixin.qq.com/cgi-bin/token")) {
        return {
          ok: true,
          status: 200,
          async json() {
            return { access_token: "access-token-1", expires_in: 7200 };
          }
        };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return { errcode: 0, openlink: "weixin://dl/business/?t=nfc-scheme" };
        }
      };
    }
  );

  const first = `gxf_${"a".repeat(43)}`;
  const second = `gxf_${"b".repeat(43)}`;
  assert.equal(await service.generate(first), "weixin://dl/business/?t=nfc-scheme");
  assert.equal(await service.generate(second), "weixin://dl/business/?t=nfc-scheme");
  assert.equal(calls.filter((call) => call.url.includes("/cgi-bin/token")).length, 1);
  assert.equal(calls.filter((call) => call.url.includes("/wxa/generatenfcscheme")).length, 2);
  const schemeCall = calls.find((call) => call.url.includes("/wxa/generatenfcscheme"));
  assert.ok(schemeCall);
  const body = JSON.parse(schemeCall.body ?? "{}");
  assert.equal(body.model_id, "model-test-1");
  assert.equal(body.jump_wxa.path, "/pages/publish/index");
  assert.equal(body.jump_wxa.query, `nfc=${first}`);
  assert.equal(body.jump_wxa.env_version, "trial");
  assert.equal("sn" in body, false);
});
