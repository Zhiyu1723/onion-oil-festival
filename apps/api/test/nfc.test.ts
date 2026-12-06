import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createNfcSchemeService, type NfcSchemeService } from "../src/nfc.js";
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

  // 真实重写会刷新 Scheme 并重新进入待写入；预览接口不应有这层副作用。
  const refreshed = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${assetId}/write-payload?refresh=1`,
    headers: owner
  });
  assert.equal(refreshed.statusCode, 200);
  scheme = refreshed.json().scheme as string;
  const afterRefresh = await app.inject({
    method: "GET",
    url: `/api/me/nfc-assets/${assetId}`,
    headers: owner
  });
  assert.equal(afterRefresh.json().asset.writeState, "pending");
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

test("未配置微信 NFC 能力时可先保存，但不能伪装成已写卡", async (context) => {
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
  assert.equal(created.json().writePayload.scheme, null);
  assert.equal(created.json().asset.hasLaunchScheme, false);
  const id = created.json().asset.id as string;
  const token = created.json().writePayload.token as string;

  const payload = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${id}/write-payload`,
    headers
  });
  assert.equal(payload.statusCode, 200);
  assert.equal(payload.json().scheme, null);

  const confirm = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${id}/confirm-write`,
    headers,
    payload: { token }
  });
  assert.equal(confirm.statusCode, 409);
  assert.equal(confirm.json().error.code, "NFC_SCHEME_MISSING");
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
