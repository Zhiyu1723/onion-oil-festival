import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  composeTagText,
  createNfcSchemeService,
  tagTokenFromTagText,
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
  assert.match(token, /^gxf_[A-Za-z0-9_-]{43}$/);
  assert.equal(created.json().writePayload.aarPackage, "com.tencent.mm");
  assert.equal(created.json().asset.writeState, "pending");
  assert.equal("ownerUserId" in created.json().asset, false);
  assert.equal("tagToken" in created.json().asset, false);

  /*
   * 核心契约：**标签里只有一个 id**（凭证本身），不含任何物品信息。
   *
   * 物品信息只存在数据库一处，读标签时用这个 id 去查。这样物主改了名称或
   * 描述都不需要重写标签，标签也不会泄露物品信息给随手读到它的人。
   */
  const tagText = created.json().writePayload.text as string;
  assert.equal(tagText, composeTagText(token));
  assert.equal(tagText, token, "写进标签的正文就是凭证本身");
  assert.equal(tagText.includes(assetInput.name), false, "标签里不应含物品名称");
  assert.equal(tagText.includes(assetInput.description), false, "标签里不应含物品描述");
  /*
   * 也不应含链接：标签里只有一个 id，写入的是纯文本记录。
   * 链接既浪费容量，也会让人以为点得开。
   */
  assert.equal(/https?:\/\//.test(tagText), false, "标签正文不应含 URL");
  assert.equal(/weixin:\/\//.test(tagText), false, "标签正文不应含微信 Scheme");
  /*
   * 容量是这个设计的直接收益：47 字节的 id 加上两条记录的开销约 75 字节，
   * 常见的 NTAG213 只有 137 字节。把上限钉住，防止以后有人往标签里加字段。
   */
  assert.ok(tagText.length <= 64, `标签正文应足够短，实际 ${tagText.length} 字节`);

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

  /*
   * 改过物品名之后，标签内容**不变** —— 标签里只有 id。
   * 这正是不把物品信息写进标签的好处：改名不需要重写实物标签，
   * 拾得者读到的永远是最新名字。
   */
  const afterEdit = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${assetId}/write-payload`,
    headers: owner
  });
  assert.equal(afterEdit.statusCode, 200);
  assert.equal(afterEdit.json().text, token, "改名后要写入标签的内容仍是同一个凭证");
  assert.equal(
    (afterEdit.json().text as string).includes("紫色保温杯（蓝色挂绳）"),
    false,
    "标签内容里不应出现物品名"
  );

  /*
   * 而物品信息要拿凭证查：同一个凭证查出来的是**新名字**。
   * 这两条断言合起来才是这个设计的完整意图 —— 标签稳定、信息最新。
   */
  const byTagText = await app.inject({
    method: "GET",
    url: `/api/nfc/resolve?scheme=${encodeURIComponent(afterEdit.json().text as string)}`,
    headers: finder
  });
  assert.equal(byTagText.statusCode, 200);
  assert.equal(byTagText.json().asset.id, assetId);
  assert.equal(byTagText.json().asset.name, "紫色保温杯（蓝色挂绳）");
  assert.equal(byTagText.json().tagToken, token);
  // resolve 回显标签内容，供小程序核对「碰到的到底是哪张标签」。
  assert.equal(byTagText.json().tagText, afterEdit.json().text);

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

  // 未配置官方能力：`scheme` 就是 null（它就是官方 Scheme 的意思），
  // 但**写入内容照样取得到** —— 写卡不依赖官方能力。
  assert.equal(created.json().writePayload.scheme, null);
  assert.equal(created.json().configuration.configured, false);
  /*
   * 这一条是本次改动的核心：**未配置官方能力时标签也必须能写**。
   * 判断依据是「有没有可写正文」，而不是「有没有官方 Scheme」；
   * 若只看 scheme，小程序会把一张写得出来的标签显示成「待配置」。
   */
  assert.equal(created.json().asset.hasLaunchScheme, true);
  assert.ok(created.json().writePayload.text as string);

  // 重新取一次写入内容：仍然取得到，且与首次一致（不因未配置而 503）。
  const payload = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${id}/write-payload`,
    headers
  });
  assert.equal(payload.statusCode, 200);
  assert.equal(payload.json().scheme, null);
  assert.equal(payload.json().text, created.json().writePayload.text);

  // 写卡确认必须能成功 —— 否则「标签可写入」就是空话。
  const confirm = await app.inject({
    method: "POST",
    url: `/api/me/nfc-assets/${id}/confirm-write`,
    headers,
    payload: { token }
  });
  assert.equal(confirm.statusCode, 200);
  assert.equal(confirm.json().asset.writeState, "written");

  /*
   * 读卡闭环：把**标签上真实会写的那串正文**交给 resolve，必须能找回这张标签。
   * 这就是拾得者的真实路径 —— 读到标签、把内容发上来、拿到物品信息。
   */
  const resolved = await app.inject({
    method: "GET",
    url: `/api/nfc/resolve?scheme=${encodeURIComponent(created.json().writePayload.text as string)}`,
    headers
  });
  assert.equal(resolved.statusCode, 200);
  assert.equal(resolved.json().asset.name, assetInput.name);
  assert.equal(resolved.json().tagToken, token);
});

test("resolve 拒绝「像凭证但不是」的标签，不会认领别人的标签", async (context) => {
  /*
   * 单独给 `tagTokenFromTagText` 和 resolve 一层直接断言。
   *
   * 为什么必须单独测：在完整流程里，判定放宽之后返回的是一个**带的垃圾串**，
   * 拿它去按 `tag_token` 查库自然查不到，于是接口照样回 404 —— 测试会一直是绿的，
   * 却掩盖了「判定已经变松」这件事。只有直接断言返回值才能盯住这个契约。
   */
  const root = mkdtempSync(path.join(os.tmpdir(), "guixun-nfc-strict-"));
  const testDatabase = await createTestDatabase({ label: "nfc_strict" });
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

  const owner = { "x-user-id": "nfc-strict-owner" };
  const created = await app.inject({
    method: "POST",
    url: "/api/nfc-assets",
    headers: owner,
    payload: assetInput
  });
  assert.equal(created.statusCode, 201);
  const token = created.json().writePayload.token as string;

  // 纯函数层面：只有「整段恰好是凭证」才算数。
  assert.equal(tagTokenFromTagText(token), token);
  assert.equal(tagTokenFromTagText(` ${token}\n`), token, "首尾空白应被容忍");
  assert.equal(tagTokenFromTagText(`我的标签 ${token}`), null);
  assert.equal(tagTokenFromTagText(`物品：保温杯\n备注：${token}`), null);
  assert.equal(tagTokenFromTagText(`${token} 补充说明`), null);
  assert.equal(tagTokenFromTagText("随便什么文字"), null);
  assert.equal(tagTokenFromTagText(`gxf_${"!".repeat(43)}`), null);
  assert.equal(tagTokenFromTagText(`gxf_${"A".repeat(42)}`), null);

  /*
   * 接口层面：把一段含有**真实凭证**的外来文字发上来，必须查不到。
   * 这是「别人的标签不该被认领」的端到端验证 —— 用的是真实存在的凭证，
   * 所以判定一旦变松就会命中这条记录。
   */
  for (const hostile of [
    `我的标签 ${token}`,
    `物品：保温杯\n备注：${token}`,
    `${token} 补充说明`
  ]) {
    const response = await app.inject({
      method: "GET",
      url: `/api/nfc/resolve?scheme=${encodeURIComponent(hostile)}`,
      headers: { "x-user-id": "nfc-strict-finder" }
    });
    assert.equal(response.statusCode, 404, `不该认领：${hostile}`);
  }

  // 而凭证本身当然要能查到。
  const ok = await app.inject({
    method: "GET",
    url: `/api/nfc/resolve?token=${encodeURIComponent(token)}`,
    headers: { "x-user-id": "nfc-strict-finder" }
  });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().tagToken, token);
});

test("标签内容：写入的凭证能被读回，且不会误认别人的标签", () => {
  /*
   * 标签里只写一个 id，所以「自洽」就是「写进去的凭证能原样读回来」。
   *
   * 真正的风险不在编码，而在**判定**：读卡器会把任何人的标签送过来，
   * 若判定太宽松，别人标签上一段恰好像凭证的文字就会被当成我们的 id，
   * 进而查出别人的物品。下面两种情况都必须被拒绝。
   */
  const tokens = [
    `gxf_${"A".repeat(43)}`,
    `gxf_${"aB0_-".repeat(8)}abc`,
    `gxf_${"1".repeat(43)}`
  ];
  for (const token of tokens) {
    const text = composeTagText(token);
    assert.equal(text, token, "标签内容就是凭证本身");
    assert.equal(tagTokenFromTagText(text), token, "写进去的凭证必须能读回来");
  }

  // 首尾空白不该影响判定（微信读到的内容可能带空白）。
  assert.equal(tagTokenFromTagText(`  ${tokens[0]}\n`), tokens[0]);

  /*
   * 「不是我们的标签」必须能被明确判定。
   * 关键在于**整段内容恰好是凭证**才算数，而不是「从中搜出一个像凭证的串」。
   */
  assert.equal(tagTokenFromTagText("随便什么文字"), null);
  assert.equal(
    tagTokenFromTagText(`我的标签 ${tokens[0]}`),
    null,
    "正文里夹着凭证不算 —— 否则别人的标签会被误认"
  );
  assert.equal(
    tagTokenFromTagText(`物品：保温杯\n备注：${tokens[0]}`),
    null,
    "多行文字里出现凭证也不算"
  );
  // 凭证格式不对（先导错、长度错、字符非法）一律不算。
  assert.equal(tagTokenFromTagText("gxf_太短"), null);
  assert.equal(tagTokenFromTagText(`gxfx_${"A".repeat(43)}`), null);
  assert.equal(tagTokenFromTagText(`gxf_${"!".repeat(43)}`), null);
  assert.equal(tagTokenFromTagText(`gxf_${"A".repeat(42)}`), null);
  assert.equal(tagTokenFromTagText(`gxf_${"A".repeat(44)}`), null);
  assert.equal(tagTokenFromTagText(""), null);

  /*
   * 旧标签兼容：早先写过链接形态的标签（自建短链 / 微信官方 Scheme）已经贴在
   * 实物上了，不能因为改版就让它们失效 —— 凭证都在最后一段。
   */
  assert.equal(
    tagTokenFromTagText(`https://nfc.guixun.local/t/${tokens[0]}`),
    tokens[0]
  );
  assert.equal(
    tagTokenFromTagText(`weixin://dl/business/?t=${tokens[1]}`),
    tokens[1]
  );
  // 但链接里没有合法凭证时仍然拒绝。
  assert.equal(tagTokenFromTagText("https://example.com/other-page"), null);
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
