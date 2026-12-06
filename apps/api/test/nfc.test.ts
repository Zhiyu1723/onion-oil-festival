import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildNfcTagUri,
  createNfcSchemeService,
  NFC_TAG_URI_BASE,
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

test("未配置微信 NFC 能力时，标签仍可写入并在小程序内读取", async (context) => {
  /*
   * 这条是「降级方案」的验收测试，也是这次从另一版合并回来时**必须保住**的一条。
   *
   * 官方「NFC 标签调起小程序」能力要 model_id，个人主体通常申请不到。若没有它
   * 就写不了卡，那 NFC 功能对绝大多数用户等于不存在。所以未配置时改为写入
   * 自建链接：小程序读到后整串发给服务端 resolve 出凭证，再跳发布页。
   *
   * 因此这里断言的是「**整条写→读链路可闭环**」，而不是「未配置就报错」——
   * 后者会把可用的降级路径锁死（这正是合并时差点丢掉的语义）。
   */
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

  // 未配置官方能力 → 写入内容回落到自建链接，但**取得到**，不报错。
  assert.equal(created.json().writePayload.scheme, buildNfcTagUri(token));
  assert.equal(created.json().asset.hasLaunchScheme, true);
  assert.equal(created.json().configuration.configured, false);

  // 重新取一次写入内容：仍然取得到，且与首次一致（不因未配置而 503）。
  const payload = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${id}/write-payload`,
    headers
  });
  assert.equal(payload.statusCode, 200);
  assert.equal(payload.json().scheme, buildNfcTagUri(token));

  // 写卡确认必须能成功 —— 否则「标签可写入」就是空话。
  const confirm = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${id}/confirm-write`,
    headers,
    payload: { token }
  });
  assert.equal(confirm.statusCode, 200);
  assert.equal(confirm.json().asset.writeState, "written");

  // 读卡闭环：把**标签上真实会写的那串内容**交给 resolve，必须能解析出这张标签。
  const resolved = await app.inject({
    method: "GET",
    url: `/api/nfc/resolve?scheme=${encodeURIComponent(buildNfcTagUri(token))}`,
    headers
  });
  assert.equal(resolved.statusCode, 200);
  assert.equal(resolved.json().asset.name, assetInput.name);

  /*
   * 再验一次**凭证解析**那条分支，而不是精确匹配。
   *
   * 上面那次 `scheme` 恰好等于库里的 `launch_scheme`，走的是精确匹配——也就是说
   * 即使 `tagTokenFromUri` 整个坏掉，上面那条也照样绿（变异测试证实了这一点）。
   * 而真实场景里两种标签会混用：先用自建链接写卡，后来申请到能力又写官方 Scheme，
   * 此时库里的 `launch_scheme` 仍是旧的自建链接，用户扫的却是官方 Scheme ——
   * 只能靠从链接里解析凭证才能找到这张标签。
   */
  const officialScheme = `weixin://dl/business/?t=${token}`;
  const byParsedToken = await app.inject({
    method: "GET",
    url: `/api/nfc/resolve?scheme=${encodeURIComponent(officialScheme)}`,
    headers
  });
  assert.equal(byParsedToken.statusCode, 200);
  assert.equal(byParsedToken.json().asset.name, assetInput.name);
  assert.equal(byParsedToken.json().tagToken, token);
});

test("标签链接：写入内容与解析出的凭证一致（读写自洽）", () => {
  /*
   * 两种形态都必须能解析回同一个凭证：
   *   - 自建降级链接 `https://nfc.guixun.local/t/gxf_...`
   *   - 官方 Scheme `weixin://dl/business/?t=gxf_...`
   *
   * 两种标签会混用（先降级写、后来申请到能力又写官方的），
   * 只要有一条读不出来，用户就会看到「不认识这张标签」。
   */
  const tokens = [
    `gxf_${"A".repeat(43)}`,
    `gxf_${"aB0_-".repeat(8)}abc`,
    `gxf_${"1".repeat(43)}`
  ];
  for (const token of tokens) {
    const uri = buildNfcTagUri(token);
    assert.ok(uri.startsWith(`${NFC_TAG_URI_BASE}/t/`));
    assert.equal(tagTokenFromUri(uri), token, `应能从 ${uri} 解析回凭证`);
  }
  // 官方 Scheme 也必须能解析，否则两种标签混用时会读不出物品。
  const official = `weixin://dl/business/?t=gxf_${"Z".repeat(43)}`;
  assert.equal(tagTokenFromUri(official), `gxf_${"Z".repeat(43)}`);
  // 坏数据一律 null，让调用方走「不认识这张标签」的路径。
  assert.equal(tagTokenFromUri(`${NFC_TAG_URI_BASE}/t/`), null);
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
