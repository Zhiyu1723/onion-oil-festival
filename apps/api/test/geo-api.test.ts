/**
 * 「附近」能力的接口级测试。
 *
 * 覆盖一条完整链路：发布时带坐标 → 存进库 → 列表返回坐标 →
 * 用 `near` 文本或 `lat`/`lng` 做附近筛选 → 结果按距离排序。
 *
 * 单元测试已经覆盖了距离公式与地名解析；这里要验证的是**它们被正确接上**，
 * 因为「接错线」不会报错，只会让功能静默失效 —— 那是很难查的一类 bug。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildServer } from "../src/server.js";
import {
  createTestDatabase,
  describeTestDatabaseRequirement
} from "./helpers/test-database.js";

// 清华园两个相距约 700 米的点（gcj02，与小程序 <map> 同坐标系）
const LIUJIAO = { latitude: 40.0034, longitude: 116.3288 };
const TUSHUGUAN = { latitude: 40.0022, longitude: 116.3203 };

async function setup(context: { after: (fn: () => Promise<void>) => void }) {
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), "guixun-geo-"));
  const testDatabase = await createTestDatabase({ label: "geo_api" });
  const app = await buildServer({
    database: testDatabase.database,
    uploadsDir: path.join(temporaryRoot, "uploads"),
    webDistDir: path.join(temporaryRoot, "web"),
    // 不灌演示数据：演示数据没有坐标，会干扰「附近」的断言。
    seed: false,
    loginRequired: false
  });

  context.after(async () => {
    await app.close();
    rmSync(temporaryRoot, { recursive: true, force: true });
  });

  return { app };
}

function itemPayload(overrides: Record<string, unknown> = {}) {
  return {
    type: "found",
    title: "捡到一张校园卡",
    category: "证件卡包",
    location: "六教",
    description: "在教室捡到的，卡面有姓名",
    contactOwner: "微信 test001",
    occurredAt: "2026-12-01T10:00:00.000Z",
    ...overrides
  };
}

test("发布时带坐标，列表与详情都能读回", async (context) => {
  const { app } = await setup(context);
  const owner = "geo-owner-1";

  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": owner },
    payload: itemPayload({ ...LIUJIAO })
  });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().id;

  const list = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: { "x-user-id": owner }
  });
  assert.equal(list.statusCode, 200);
  const item = list.json().items.find((i: { id: string }) => i.id === id);
  assert.ok(item, "刚发布的条目应出现在列表里");
  assert.ok(
    Math.abs(item.latitude - LIUJIAO.latitude) < 1e-9,
    `列表应返回纬度，实际 ${item.latitude}`
  );
  assert.ok(
    Math.abs(item.longitude - LIUJIAO.longitude) < 1e-9,
    `列表应返回经度，实际 ${item.longitude}`
  );

  const detail = await app.inject({
    method: "GET",
    url: `/api/items/${id}`,
    headers: { "x-user-id": owner }
  });
  assert.equal(detail.statusCode, 200);
  assert.ok(
    Math.abs(detail.json().latitude - LIUJIAO.latitude) < 1e-9,
    "详情也应返回纬度"
  );
});

test("不带坐标也能发布（坐标是可选的）", async (context) => {
  const { app } = await setup(context);

  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "geo-owner-2" },
    payload: itemPayload()
  });
  assert.equal(created.statusCode, 201, created.body);

  const list = await app.inject({
    method: "GET",
    url: "/api/items",
    headers: { "x-user-id": "geo-owner-2" }
  });
  const item = list.json().items.find(
    (i: { id: string }) => i.id === created.json().id
  );
  assert.equal(item.latitude, null, "没给坐标时应是 null");
  assert.equal(item.longitude, null);
});

test("只给一半坐标会被拒绝，而不是静默丢弃", async (context) => {
  const { app } = await setup(context);

  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "geo-owner-3" },
    payload: itemPayload({ latitude: 40.0034 })
  });
  assert.equal(
    created.statusCode,
    400,
    "半对坐标必须报错，否则用户以为位置标上了"
  );
  assert.match(created.json().error?.message ?? "", /不完整/);
});

test("(0,0) 会被拒绝，并明确提示是定位失败", async (context) => {
  const { app } = await setup(context);

  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "geo-owner-4" },
    payload: itemPayload({ latitude: 0, longitude: 0 })
  });
  assert.equal(created.statusCode, 400);
  assert.match(created.json().error?.message ?? "", /定位失败/);
});

test("校园范围外的坐标会被拒绝", async (context) => {
  const { app } = await setup(context);

  for (const coords of [
    { latitude: 31.23, longitude: 121.47 }, // 上海
    { latitude: 116.3288, longitude: 40.0034 } // 经纬度写反
  ]) {
    const created = await app.inject({
      method: "POST",
      url: "/api/items",
      headers: { "x-user-id": "geo-owner-5" },
      payload: itemPayload(coords)
    });
    assert.equal(
      created.statusCode,
      400,
      `坐标 ${JSON.stringify(coords)} 应被拒绝`
    );
    assert.match(created.json().error?.message ?? "", /超出校园范围/);
  }
});

test("near 参数走地名模糊匹配做附近筛选", async (context) => {
  const { app } = await setup(context);
  const owner = "geo-owner-6";

  // 六教附近一条
  await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": owner },
    payload: itemPayload({
      title: "六教附近的校园卡",
      location: "六教",
      ...LIUJIAO
    })
  });
  // 图书馆附近一条（相距约 700 米，在 1 公里半径内）
  await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": owner },
    payload: itemPayload({
      title: "图书馆附近的耳机",
      category: "电子设备",
      location: "图书馆",
      ...TUSHUGUAN
    })
  });
  // 没有坐标的一条（应被排除）
  await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": owner },
    payload: itemPayload({ title: "没有位置的钥匙", category: "钥匙" })
  });

  // 用别名写法，验证模糊匹配：「第六教学楼」应等同于「六教」
  const response = await app.inject({
    method: "GET",
    url: `/api/items?near=${encodeURIComponent("第六教学楼")}`,
    headers: { "x-user-id": owner }
  });

  assert.equal(response.statusCode, 200, response.body);
  const body = response.json();
  assert.equal(body.matchMode, "nearby", "只给地点时应进入附近模式");
  assert.ok(body.near, "应返回 near 元信息");
  assert.equal(body.near.source, "dictionary", "地名解析的坐标来源是字典估算");
  assert.equal(body.near.label, "六教", "应归一成标准地名");

  const titles = body.items.map((i: { title: string }) => i.title);
  assert.ok(titles.includes("六教附近的校园卡"), "半径内的条目应返回");
  assert.ok(
    !titles.includes("没有位置的钥匙"),
    "没有坐标的条目不该出现在附近结果里"
  );

  // 按距离升序，且带 distanceMeters
  const distances = body.items.map((i: { distanceMeters: number }) => i.distanceMeters);
  for (let i = 1; i < distances.length; i += 1) {
    assert.ok(
      distances[i] >= distances[i - 1],
      `附近结果应按距离升序：${distances.join(", ")}`
    );
  }
  assert.equal(distances[0], 0, "就在六教的条目距离应为 0");
});

test("解析不出的地名不会报错，会退回普通列表", async (context) => {
  const { app } = await setup(context);

  await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "geo-owner-7" },
    payload: itemPayload({ ...LIUJIAO })
  });

  const response = await app.inject({
    method: "GET",
    url: `/api/items?near=${encodeURIComponent("中关村地铁站")}`,
    headers: { "x-user-id": "geo-owner-7" }
  });

  assert.equal(response.statusCode, 200, "地名不认识也不该让请求失败");
  const body = response.json();
  assert.equal(body.matchMode, "recent", "应退回按时间倒序");
  assert.equal(body.near, null, "没有解析出地点时 near 应为 null");
  assert.equal(body.items.length, 1, "条目仍应返回");
});

test("显式坐标优先于地名文本", async (context) => {
  const { app } = await setup(context);

  await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "geo-owner-8" },
    payload: itemPayload({ title: "六教的卡", location: "六教", ...LIUJIAO })
  });

  // 同时给 near（图书馆）和显式坐标（六教）—— 显式坐标应当赢
  const response = await app.inject({
    method: "GET",
    url: `/api/items?near=${encodeURIComponent("图书馆")}&lat=${LIUJIAO.latitude}&lng=${LIUJIAO.longitude}`,
    headers: { "x-user-id": "geo-owner-8" }
  });

  assert.equal(response.statusCode, 200, response.body);
  const body = response.json();
  assert.equal(
    body.near.source,
    "user",
    "给了显式坐标时来源应是 user，而不是字典"
  );
  assert.equal(body.items[0].distanceMeters, 0, "应以显式坐标为准计算距离");
});

test("关键词与地点同时给：文字匹配为主，附近只做微调", async (context) => {
  const { app } = await setup(context);

  await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "geo-owner-9" },
    payload: itemPayload({
      title: "捡到一张校园卡",
      location: "六教",
      ...LIUJIAO
    })
  });
  await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "geo-owner-9" },
    payload: itemPayload({
      title: "捡到一把雨伞",
      category: "其他",
      location: "图书馆",
      ...TUSHUGUAN
    })
  });

  const response = await app.inject({
    method: "GET",
    url: `/api/items?q=${encodeURIComponent("校园卡")}&near=${encodeURIComponent("图书馆")}`,
    headers: { "x-user-id": "geo-owner-9" }
  });

  assert.equal(response.statusCode, 200, response.body);
  const body = response.json();
  assert.equal(body.matchMode, "fuzzy", "有关键词时走文字匹配");
  assert.equal(
    body.items[0].title,
    "捡到一张校园卡",
    "文字相关的条目应排第一，即使它在更远处"
  );
});
