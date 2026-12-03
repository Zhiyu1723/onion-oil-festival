import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildServer } from "../src/server.js";
import { createTestDatabase } from "./helpers/test-database.js";

const ONE_PIXEL_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function workspace() {
  const root = mkdtempSync(path.join(os.tmpdir(), "guixun-edit-"));
  const testDatabase = await createTestDatabase({ label: "item_mutation" });
  return {
    root,
    uploadsDir: path.join(root, "uploads"),
    options: {
      database: testDatabase.database,
      uploadsDir: path.join(root, "uploads"),
      webDistDir: path.join(root, "web"),
      seed: true
    }
  };
}

async function login(app: Awaited<ReturnType<typeof buildServer>>, id: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { code: `code-${id}`, anonymousId: id }
  });
  assert.equal(response.statusCode, 200);
  return { authorization: `Bearer ${response.json().token as string}` };
}

async function uploadImage(
  app: Awaited<ReturnType<typeof buildServer>>,
  headers: Record<string, string>
) {
  const response = await app.inject({
    method: "POST",
    url: "/api/uploads",
    headers,
    payload: { dataUrl: ONE_PIXEL_PNG }
  });
  assert.equal(response.statusCode, 200);
  return response.json().url as string;
}

test("编辑信息：发布者可改字段与图片，非发布者被拒", async (context) => {
  const space = await workspace();
  const app = await buildServer(space.options);
  context.after(async () => {
    await app.close();
    rmSync(space.root, { recursive: true, force: true });
  });

  const owner = await login(app, "edit-owner-000001");
  const stranger = await login(app, "edit-stranger-0001");

  const firstImage = await uploadImage(app, owner);
  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: owner,
    payload: {
      type: "lost",
      title: "编辑前的名称",
      category: "电子设备",
      location: "一教 101",
      occurredAt: new Date().toISOString(),
      description: "这是编辑之前的一段公开描述文字，用于验证更新。",
      contactOwner: "13800000000",
      imageUrls: [firstImage]
    }
  });
  assert.equal(created.statusCode, 201);
  const itemId = created.json().id as string;

  // 非发布者不能编辑。
  const forbiddenEdit = await app.inject({
    method: "PUT",
    url: `/api/items/${itemId}`,
    headers: stranger,
    payload: {
      type: "lost",
      title: "被别人改掉的名称",
      category: "电子设备",
      location: "一教 101",
      occurredAt: new Date().toISOString(),
      description: "非发布者尝试修改这段描述，应当被服务端拒绝。",
      contactOwner: "13800000001",
      imageUrls: []
    }
  });
  assert.equal(forbiddenEdit.statusCode, 403);
  assert.equal(forbiddenEdit.json().error.code, "FORBIDDEN");

  // 编辑不存在的 id 应当 404。
  const missing = await app.inject({
    method: "PUT",
    url: "/api/items/does-not-exist",
    headers: owner,
    payload: { type: "lost", title: "x", category: "电子设备" }
  });
  assert.equal(missing.statusCode, 404);

  // 发布者替换图片并修改字段。
  const secondImage = await uploadImage(app, owner);
  const updated = await app.inject({
    method: "PUT",
    url: `/api/items/${itemId}`,
    headers: owner,
    payload: {
      type: "found",
      title: "编辑后的名称",
      category: "书籍资料",
      location: "二教 204",
      occurredAt: new Date().toISOString(),
      description: "这是编辑之后的一段公开描述文字，字段应当全部更新。",
      contactOwner: "13900000000",
      imageUrls: [secondImage]
    }
  });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.json().title, "编辑后的名称");
  assert.equal(updated.json().type, "found");
  assert.equal(updated.json().category, "书籍资料");
  assert.equal(updated.json().location, "二教 204");
  assert.deepEqual(updated.json().images, [secondImage]);
  assert.equal(updated.json().isOwner, true);

  // 被移除的旧图片文件应当从磁盘清理。
  const firstFileName = firstImage.replace(/^\/uploads\//, "");
  assert.equal(
    existsSync(path.join(space.uploadsDir, firstFileName)),
    false,
    "替换掉的旧图片应当被清理，避免产生孤儿文件"
  );

  // 公开列表应反映更新后的标题。
  const list = await app.inject({
    method: "GET",
    url: "/api/items?q=编辑后的名称",
    headers: owner
  });
  assert.equal(list.statusCode, 200);
  assert.ok(
    list.json().items.some((item: { id: string }) => item.id === itemId),
    "编辑后的信息应当能被检索到"
  );
});

test("删除信息：发布者可删除，申请级联清除，非发布者被拒", async (context) => {
  const space = await workspace();
  const app = await buildServer(space.options);
  context.after(async () => {
    await app.close();
    rmSync(space.root, { recursive: true, force: true });
  });

  const owner = await login(app, "del-owner-00000001");
  const applicant = await login(app, "del-applicant-001");

  const image = await uploadImage(app, owner);
  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: owner,
    payload: {
      type: "found",
      title: "待删除的招领信息",
      category: "钥匙",
      location: "图书馆南门",
      occurredAt: new Date().toISOString(),
      description: "这条信息稍后会被发布者删除，用于验证级联清理。",
      contactOwner: "13700000000",
      imageUrls: [image]
    }
  });
  assert.equal(created.statusCode, 201);
  const itemId = created.json().id as string;

  const claim = await app.inject({
    method: "POST",
    url: `/api/items/${itemId}/claims`,
    headers: applicant,
    payload: {
      description: "我的钥匙扣上有一个蓝色挂件，请核对。",
      contact: "13600000000"
    }
  });
  assert.equal(claim.statusCode, 201);

  // 非发布者不能删除。
  const forbiddenDelete = await app.inject({
    method: "DELETE",
    url: `/api/items/${itemId}`,
    headers: applicant
  });
  assert.equal(forbiddenDelete.statusCode, 403);

  const deleted = await app.inject({
    method: "DELETE",
    url: `/api/items/${itemId}`,
    headers: owner
  });
  assert.equal(deleted.statusCode, 200);
  assert.equal(deleted.json().ok, true);

  // 详情应当已经不存在。
  const detail = await app.inject({
    method: "GET",
    url: `/api/items/${itemId}`,
    headers: owner
  });
  assert.equal(detail.statusCode, 404);

  // 图片文件应当被清理。
  assert.equal(
    existsSync(path.join(space.uploadsDir, image.replace(/^\/uploads\//, ""))),
    false,
    "删除信息后其图片文件应当一并清理"
  );

  // 申请人提交的申请也应当随信息一起消失。
  const myClaims = await app.inject({
    method: "GET",
    url: "/api/me/claims",
    headers: applicant
  });
  assert.equal(myClaims.statusCode, 200);
  assert.equal(
    myClaims.json().claims.filter((row: { itemId: string }) => row.itemId === itemId)
      .length,
    0,
    "信息删除后，指向它的认领申请应当被级联清除"
  );

  // 重复删除应当返回 404 而不是 500。
  const again = await app.inject({
    method: "DELETE",
    url: `/api/items/${itemId}`,
    headers: owner
  });
  assert.equal(again.statusCode, 404);
});

test("空 JSON 请求体：返回 400 而不是 500", async (context) => {
  const space = await workspace();
  const app = await buildServer(space.options);
  context.after(async () => {
    await app.close();
    rmSync(space.root, { recursive: true, force: true });
  });

  const owner = await login(app, "empty-body-00000001");

  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: owner,
    payload: {
      type: "lost",
      title: "空请求体回归测试物品",
      category: "其他",
      location: "一教 101",
      occurredAt: new Date().toISOString(),
      description: "这条信息用于验证空 JSON 请求体不会被报成服务端错误。",
      contactOwner: "13800000000",
      imageUrls: []
    }
  });
  assert.equal(created.statusCode, 201);
  const itemId = created.json().id as string;

  // 模拟微信小程序 wx.request 的真实行为。
  //
  // wx.request 在没有请求体时会自动补上 `content-type: application/json`
  // 并带 `content-length: 0`（已用回声服务器实测确认），因此小程序发出的
  // DELETE 就是「声明了 JSON 但内容为空」。这种请求必须被接受：
  // 否则「删除自己发布的信息」在真机上会直接失败。
  const emptyBody = await app.inject({
    method: "DELETE",
    url: `/api/items/${itemId}`,
    headers: { ...owner, "content-type": "application/json" },
    payload: ""
  });
  assert.equal(
    emptyBody.statusCode,
    200,
    "空 JSON 请求体应被视为没有请求体（wx.request 的默认行为）"
  );

  // 但格式错误的 JSON 仍然必须被拒绝，不能因为放宽空内容而失去校验。
  const brokenJson = await app.inject({
    method: "DELETE",
    url: `/api/items/does-not-exist`,
    headers: { ...owner, "content-type": "application/json" },
    payload: "{不是合法 JSON"
  });
  assert.equal(
    brokenJson.statusCode,
    400,
    "格式错误的 JSON 应当返回 400，而不是 500"
  );
});
