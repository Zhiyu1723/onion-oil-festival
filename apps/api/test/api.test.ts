import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AiService } from "../src/ai.js";
import { buildServer } from "../src/server.js";
import { createTestDatabase } from "./helpers/test-database.js";

test("失物招领闭环：发布、检索、申请、联系与关闭", async (context) => {
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), "guixun-api-"));
  const testDatabase = await createTestDatabase({ label: "api_flow" });
  const app = await buildServer({
    database: testDatabase.database,
    uploadsDir: path.join(temporaryRoot, "uploads"),
    webDistDir: path.join(temporaryRoot, "web"),
    seed: true,
    // 业务闭环用例与登录门禁无关；门禁由 login-gate.test.ts 单独覆盖。
    loginRequired: false
  });

  context.after(async () => {
    await app.close();
    rmSync(temporaryRoot, { recursive: true, force: true });
  });

  const owner = "owner-user-0001";
  const applicant = "applicant-user-0001";

  const health = await app.inject({
    method: "GET",
    url: "/api/health"
  });
  assert.equal(health.statusCode, 200);
  assert.equal(health.json().ok, true);

  const initialList = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: { "x-user-id": owner }
  });
  assert.equal(initialList.statusCode, 200);
  assert.equal(initialList.json().items.length, 5);

  const missingIdentity = await app.inject({
    method: "POST",
    url: "/api/items",
    payload: {}
  });
  assert.equal(missingIdentity.statusCode, 401);

  const imageUpload = await app.inject({
    method: "POST",
    url: "/api/uploads",
    headers: { "x-user-id": owner },
    payload: {
      dataUrl:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    }
  });
  assert.equal(imageUpload.statusCode, 200);
  const imageUrl = imageUpload.json().url as string;
  assert.match(imageUrl, /^\/uploads\/[a-f0-9-]+\.png$/);

  const uploadedImage = await app.inject({
    method: "GET",
    url: imageUrl
  });
  assert.equal(uploadedImage.statusCode, 200);
  assert.match(uploadedImage.headers["content-type"] ?? "", /^image\/png/);
  assert.ok(uploadedImage.rawPayload.length > 0);

  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": owner },
    payload: {
      type: "lost",
      title: "蓝色水杯",
      category: "其他",
      location: "图书馆二楼饮水区",
      occurredAt: new Date().toISOString(),
      description: "杯身有白色云朵贴纸，杯盖边缘有一道小缺口。",
      contactOwner: "owner@example.edu.cn",
      imageUrls: [imageUrl]
    }
  });
  assert.equal(created.statusCode, 201);
  const createdItem = created.json();
  assert.equal(createdItem.title, "蓝色水杯");
  assert.equal(createdItem.isOwner, true);
  assert.deepEqual(createdItem.images, [imageUrl]);
  assert.equal(createdItem.coverImage, imageUrl);
  assert.equal("contactOwner" in createdItem, false);

  const publicDetail = await app.inject({
    method: "GET",
    url: `/api/items/${createdItem.id}`,
    headers: { "x-user-id": applicant }
  });
  assert.equal(publicDetail.statusCode, 200);
  assert.equal(publicDetail.json().isOwner, false);
  assert.equal("contactOwner" in publicDetail.json(), false);

  const search = await app.inject({
    method: "GET",
    url: "/api/items?q=%E4%BA%91%E6%9C%B5&category=%E5%85%B6%E4%BB%96",
    headers: { "x-user-id": applicant }
  });
  assert.equal(search.statusCode, 200);
  assert.equal(search.json().items.length, 1);
  assert.equal(search.json().items[0].id, createdItem.id);

  const ownClaim = await app.inject({
    method: "POST",
    url: `/api/items/${createdItem.id}/claims`,
    headers: { "x-user-id": owner },
    payload: {
      description: "这是我自己的信息，不应该能够申请。",
      contact: "owner@example.edu.cn"
    }
  });
  assert.equal(ownClaim.statusCode, 400);

  const claim = await app.inject({
    method: "POST",
    url: `/api/items/${createdItem.id}/claims`,
    headers: { "x-user-id": applicant },
    payload: {
      description: "杯盖缺口在左侧，杯底还有一张蓝色姓名贴。",
      contact: "applicant@example.edu.cn"
    }
  });
  assert.equal(claim.statusCode, 201);
  const claimId = claim.json().id as string;

  const duplicateClaim = await app.inject({
    method: "POST",
    url: `/api/items/${createdItem.id}/claims`,
    headers: { "x-user-id": applicant },
    payload: {
      description: "重复提交也不能再次创建申请。",
      contact: "applicant@example.edu.cn"
    }
  });
  assert.equal(duplicateClaim.statusCode, 409);

  const ownerDashboard = await app.inject({
    method: "GET",
    url: "/api/me/items",
    headers: { "x-user-id": owner }
  });
  assert.equal(ownerDashboard.statusCode, 200);
  const managedItem = ownerDashboard
    .json()
    .items.find((item: { id: string }) => item.id === createdItem.id);
  assert.ok(managedItem);
  assert.equal(managedItem.status, "contacted");
  assert.equal(managedItem.claims.length, 1);
  assert.equal(managedItem.claims[0].contact, "applicant@example.edu.cn");

  const applicantDashboard = await app.inject({
    method: "GET",
    url: "/api/me/claims",
    headers: { "x-user-id": applicant }
  });
  assert.equal(applicantDashboard.statusCode, 200);
  assert.equal(applicantDashboard.json().claims.length, 1);
  assert.equal(applicantDashboard.json().claims[0].itemId, createdItem.id);

  const markContacted = await app.inject({
    method: "POST",
    url: `/api/me/claims/${claimId}/contacted`,
    headers: { "x-user-id": owner }
  });
  assert.equal(markContacted.statusCode, 200);

  const close = await app.inject({
    method: "POST",
    url: `/api/items/${createdItem.id}/close`,
    headers: { "x-user-id": owner }
  });
  assert.equal(close.statusCode, 200);

  const afterClose = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: { "x-user-id": applicant }
  });
  assert.equal(
    afterClose
      .json()
      .items.some((item: { id: string }) => item.id === createdItem.id),
    false
  );
});

test("模糊搜索与自动匹配：支持近似文本且只推荐相反类型", async (context) => {
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), "guixun-match-"));
  const testDatabase = await createTestDatabase({ label: "api_match" });
  const disabledAi: AiService = {
    enabled: false,
    model: null,
    async rank() {
      return [];
    }
  };
  const app = await buildServer({
    database: testDatabase.database,
    uploadsDir: path.join(temporaryRoot, "uploads"),
    webDistDir: path.join(temporaryRoot, "web"),
    seed: true,
    // 业务闭环用例与登录门禁无关；门禁由 login-gate.test.ts 单独覆盖。
    loginRequired: false,
    ai: disabledAi
  });

  context.after(async () => {
    await app.close();
    rmSync(temporaryRoot, { recursive: true, force: true });
  });

  const foundOwner = "found-owner-0001";
  const createdFound = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": foundOwner },
    payload: {
      type: "found",
      title: "绿色卡包，金色拉链",
      category: "证件卡包",
      location: "一教 A 座二层自习区",
      occurredAt: new Date().toISOString(),
      description:
        "深绿色卡包，金色拉链，里面能看到校园卡和公交卡，外袋有一道浅划痕。",
      contactOwner: "found@example.edu.cn",
      imageUrls: []
    }
  });
  assert.equal(createdFound.statusCode, 201);

  const closedFound = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": foundOwner },
    payload: {
      type: "found",
      title: "深绿色卡包，已归还",
      category: "证件卡包",
      location: "一教 A 座",
      occurredAt: new Date().toISOString(),
      description: "与演示寻物信息高度相似，但这条信息即将关闭。",
      contactOwner: "found@example.edu.cn",
      imageUrls: []
    }
  });
  assert.equal(closedFound.statusCode, 201);
  const closedItemId = closedFound.json().id as string;

  const closed = await app.inject({
    method: "POST",
    url: `/api/items/${closedItemId}/close`,
    headers: { "x-user-id": foundOwner }
  });
  assert.equal(closed.statusCode, 200);

  const typoSearch = await app.inject({
    method: "GET",
    url: "/api/items?q=%E7%BB%BF%E5%8D%A1%E5%8C%85",
    headers: { "x-user-id": "search-user-0001" }
  });
  assert.equal(typoSearch.statusCode, 200);
  assert.equal(typoSearch.json().matchMode, "fuzzy");
  assert.ok(
    typoSearch
      .json()
      .items.some((item: { id: string }) => item.id === "demo-lost-card")
  );

  const nonContiguousSearch = await app.inject({
    method: "GET",
    url: "/api/items?q=%E9%BB%91%E4%BC%9E%E7%BA%A2%E7%BB%B3",
    headers: { "x-user-id": "search-user-0001" }
  });
  assert.equal(nonContiguousSearch.statusCode, 200);
  assert.ok(
    nonContiguousSearch
      .json()
      .items.some(
        (item: { id: string }) => item.id === "demo-found-umbrella"
      )
  );

  const matches = await app.inject({
    method: "GET",
    url: "/api/items/demo-lost-card/matches?ai=0",
    headers: { "x-user-id": "search-user-0001" }
  });
  assert.equal(matches.statusCode, 200);
  const matchedItems = matches.json().items as Array<{
    id: string;
    type: "lost" | "found";
    matchReason?: string;
  }>;
  assert.ok(
    matchedItems.some((item) => item.id === createdFound.json().id)
  );
  assert.ok(matchedItems.every((item) => item.type === "found"));
  assert.ok(matchedItems.every((item) => item.id !== closedItemId));
  assert.ok(
    matchedItems.some((item) => typeof item.matchReason === "string")
  );

  const fallbackSearch = await app.inject({
    method: "GET",
    url: "/api/items?q=%E9%BB%91%E4%BC%9E%E7%BA%A2%E7%BB%B3&ai=1",
    headers: { "x-user-id": "search-user-0001" }
  });
  assert.equal(fallbackSearch.statusCode, 200);
  assert.equal(fallbackSearch.json().matchMode, "fuzzy");
  assert.equal(fallbackSearch.json().ai.used, false);
  assert.match(fallbackSearch.json().ai.message, /尚未在服务端配置/);
});

test("AI 重排与失败降级：密钥不进入响应", async (context) => {
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), "guixun-ai-"));
  const testDatabase = await createTestDatabase({ label: "api_ai" });
  let shouldFail = false;
  const secretMarker = "sk-test-must-not-leak";
  const fakeAi: AiService & { apiKey: string } = {
    enabled: true,
    model: "test-model",
    apiKey: secretMarker,
    async rank(_context, candidates) {
      if (shouldFail) {
        throw new Error("upstream unavailable");
      }
      const first = candidates[0];
      return first
        ? [
            {
              id: first.id,
              score: 0.93,
              reason: "测试语义重排"
            }
          ]
        : [];
    }
  };
  const app = await buildServer({
    database: testDatabase.database,
    uploadsDir: path.join(temporaryRoot, "uploads"),
    webDistDir: path.join(temporaryRoot, "web"),
    seed: true,
    // 业务闭环用例与登录门禁无关；门禁由 login-gate.test.ts 单独覆盖。
    loginRequired: false,
    ai: fakeAi
  });

  context.after(async () => {
    await app.close();
    rmSync(temporaryRoot, { recursive: true, force: true });
  });

  const status = await app.inject({
    method: "GET",
    url: "/api/ai/status"
  });
  assert.equal(status.statusCode, 200);
  assert.equal(status.json().configured, true);
  assert.equal(status.json().model, "test-model");
  assert.equal(status.body.includes(secretMarker), false);
  assert.equal("apiKey" in status.json(), false);

  const aiSearch = await app.inject({
    method: "GET",
    url: "/api/items?q=%E7%BB%BF%E5%8D%A1%E5%8C%85&ai=1",
    headers: { "x-user-id": "ai-search-user-0001" }
  });
  assert.equal(aiSearch.statusCode, 200);
  assert.equal(aiSearch.json().matchMode, "ai");
  assert.equal(aiSearch.json().ai.used, true);
  assert.equal(aiSearch.json().items.length, 1);
  assert.equal(aiSearch.json().items[0].matchReason, "测试语义重排");
  assert.equal(aiSearch.body.includes(secretMarker), false);

  shouldFail = true;
  const fallback = await app.inject({
    method: "GET",
    url: "/api/items?q=%E7%BB%BF%E5%8D%A1%E5%8C%85&ai=1",
    headers: { "x-user-id": "ai-search-user-0001" }
  });
  assert.equal(fallback.statusCode, 200);
  assert.equal(fallback.json().matchMode, "fuzzy");
  assert.equal(fallback.json().ai.used, false);
  assert.match(fallback.json().ai.message, /自动切换到本地模糊匹配/);
    assert.equal(fallback.body.includes(secretMarker), false);
  });

test("发布时不填地点、公开特征与联系方式也能成功，并写入缺省值", async (context) => {
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), "guixun-api-"));
  const testDatabase = await createTestDatabase({ label: "api_defaults" });
  const app = await buildServer({
    database: testDatabase.database,
    uploadsDir: path.join(temporaryRoot, "uploads"),
    webDistDir: path.join(temporaryRoot, "web"),
    seed: false,
    loginRequired: false
  });

  context.after(async () => {
    await app.close();
    rmSync(temporaryRoot, { recursive: true, force: true });
  });

  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "owner-defaults-0001" },
    payload: {
      type: "found",
      title: "一把旧钥匙",
      category: "钥匙",
      occurredAt: new Date().toISOString(),
      description: "   ",
      contactOwner: ""
    }
  });

  assert.equal(created.statusCode, 201);
  const detail = created.json();
  assert.equal(detail.location, "未填写地点");
  assert.equal(detail.description, "发布者未填写物品特征说明。");
  assert.equal(detail.ownerContact, "未填写联系方式");
  assert.equal(detail.latitude, null);
  assert.equal(detail.longitude, null);
  assert.equal(detail.coordinateSource, "none");
});
