import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAdminAuthService } from "../src/admin-auth.js";
import { applyTableMigrations } from "../src/db.js";
import {
  createLandmarkStore,
  seedLandmarks,
  type EditableLandmark
} from "../src/landmark-store.js";
import { CAMPUS_LANDMARKS } from "../src/landmarks.js";
import { buildServer } from "../src/server.js";
import { createTestDatabase } from "./helpers/test-database.js";

const ADMIN_TOKEN = "test-admin-token-1234567890";
const auth = { authorization: `Bearer ${ADMIN_TOKEN}` };

function temporaryRoot(): string {
  return mkdtempSync(path.join(os.tmpdir(), "guixun-landmark-"));
}

async function makeApp(
  database: Awaited<ReturnType<typeof createTestDatabase>>["database"]
) {
  const root = temporaryRoot();
  return await buildServer({
    database,
    uploadsDir: path.join(root, "uploads"),
    webDistDir: path.join(root, "web"),
    // 不灌演示数据：这些用例关心的是字典，演示条目只会干扰断言。
    seed: false,
    loginRequired: false,
    adminAuth: createAdminAuthService({ ADMIN_TOKEN })
  });
}

/** 发一条信息并回读它的坐标。 */
async function publishAndRead(
  app: Awaited<ReturnType<typeof buildServer>>,
  location: string
): Promise<{ latitude: number | null; longitude: number | null; source: string | null }> {
  const created = await app.inject({
    method: "POST",
    url: "/api/admin/items",
    headers: auth,
    payload: {
      type: "found",
      title: `在${location}拾到一把钥匙`,
      category: "钥匙",
      location,
      description: "在校内拾到一串钥匙，挂着一个蓝色小车挂件。",
      contactOwner: "13800000000",
      occurredAt: new Date().toISOString()
    }
  });
  assert.equal(created.statusCode, 201, `新建应成功，实际 ${created.statusCode}`);

  const id = (created.json() as { id: string }).id;
  const detail = await app.inject({
    method: "GET",
    url: `/api/admin/items/${id}`,
    headers: auth
  });
  assert.equal(detail.statusCode, 200);
  /*
   * 详情接口是把字段**直接摊开**返回的（`{ ...detail, claims }`），
   * 没有 `{ item: ... }` 这一层。第一版我按后者取，拿到 undefined，
   * 报出来的是 "Cannot read properties of undefined" ——
   * 是测试写错了响应形状，不是接口有问题。
   */
  const item = detail.json() as {
    latitude: number | null;
    longitude: number | null;
    coordinateSource: string | null;
  };
  assert.ok(item, "详情接口应当返回条目本身");
  return {
    latitude: item.latitude,
    longitude: item.longitude,
    source: item.coordinateSource
  };
}

test("首次启动把代码字典播种进表，且播种是幂等的", async (context) => {
  const testDatabase = await createTestDatabase({ label: "landmark_seed" });
  context.after(() => testDatabase.close());

  /*
   * 表必须由迁移建出来。
   *
   * 这条看起来像废话，但它盯的是 `CREATE TABLE IF NOT EXISTS` 那个坑：
   * 已部署的库不会因为 SCHEMA 里多了这张表就长出它来，只有
   * `applyTableMigrations` 会补。删掉那个调用，这里立刻变红。
   */
  const before = await testDatabase.database
    .prepare("SELECT COUNT(*) AS c FROM landmarks")
    .get();
  assert.equal(
    Number((before as { c: number }).c),
    0,
    "刚建好的库应当是空表（迁移只建表、不播种）"
  );

  const first = await seedLandmarks(testDatabase.database);
  assert.equal(
    first.inserted,
    CAMPUS_LANDMARKS.length,
    "第一次播种应当把代码字典整份补进去"
  );

  // 再播一次不该重复插入 —— 否则每次部署都会把表翻倍。
  const second = await seedLandmarks(testDatabase.database);
  assert.equal(second.inserted, 0, "重复播种不该再插入任何行");

  const total = await testDatabase.database
    .prepare("SELECT COUNT(*) AS c FROM landmarks")
    .get();
  assert.equal(Number((total as { c: number }).c), CAMPUS_LANDMARKS.length);
});

test("播种不覆盖管理员改过的值，也不把管理员删掉的地点塞回来", async (context) => {
  const testDatabase = await createTestDatabase({ label: "landmark_seed_keeps" });
  context.after(() => testDatabase.close());

  const store = createLandmarkStore(testDatabase.database);
  await seedLandmarks(testDatabase.database);

  /*
   * 这是整个功能能不能成立的关键。
   *
   * 播种每次启动都会跑。如果它「顺手把默认值刷回去」，管理员改过的坐标
   * 会在下次部署被悄悄顶掉 —— 那比没有这个功能更糟，因为你以为改好了，
   * 过几天又变回去，而且没有任何提示。
   */
  await store.update("dongmen", {
    id: "dongmen",
    name: "东门（主校门）",
    aliases: ["东校门"],
    latitude: 40.0011,
    longitude: 116.3399,
    zone: "校门区"
  });

  // 管理员删掉一个默认地点。
  await seedLandmarks(testDatabase.database);
  const removed = await testDatabase.database
    .prepare("SELECT 1 AS ok FROM landmarks WHERE id = ?")
    .get("ximen");
  assert.ok(removed, "前置条件：ximen 应当已被播种进来");
  await store.remove("ximen");

  // 模拟一次「重新部署」：再播一次种。
  await seedLandmarks(testDatabase.database);

  const editable = await store.listEditable();
  const dongmen = editable.find((item) => item.id === "dongmen");
  assert.ok(dongmen, "东门条目应当还在");
  assert.equal(dongmen.name, "东门（主校门）", "管理员改的名字不该被默认值顶掉");
  assert.equal(dongmen.latitude, 40.0011, "管理员改的坐标不该被默认值顶掉");
  assert.equal(dongmen.source, "admin", "改过的一律记 admin，便于区分默认值");

  const ximen = editable.find((item) => item.id === "ximen");
  assert.equal(
    ximen,
    undefined,
    "管理员删掉的地点不该在下次播种时又冒出来"
  );
});

test("已有的旧表会被补上 deleted_at 列", async (context) => {
  const testDatabase = await createTestDatabase({ label: "landmark_alter" });
  context.after(() => testDatabase.close());

  /*
   * 模拟「线上那张已经建好的 landmarks 表」：把新列删掉。
   *
   * 这条测试盯的是 `LANDMARKS_COLUMN_MIGRATIONS`。`CREATE TABLE IF NOT EXISTS`
   * 对已存在的表什么都不做，所以后来新增的 `deleted_at` 只能靠 ALTER 补上 ——
   * 漏了那一步，线上第一条查询就报 `Unknown column 'deleted_at'`，
   * 而本地新建的库完全正常（因为 SCHEMA 里直接带着这一列）。
   * 这种「新库正常、老库报错」的差异，只有显式构造才能测出来。
   */
  await testDatabase.database.exec(
    "ALTER TABLE landmarks DROP COLUMN deleted_at"
  );

  const dropped = await testDatabase.database
    .prepare(
      `SELECT COLUMN_NAME AS columnName
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'landmarks'
          AND COLUMN_NAME = 'deleted_at'`
    )
    .get();
  assert.equal(dropped, undefined, "前置条件：这一列应当已经被删掉");

  // 再走一次迁移，它应当把列补回来。
  await applyTableMigrations(testDatabase.database);

  const restored = await testDatabase.database
    .prepare(
      `SELECT COLUMN_NAME AS columnName
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'landmarks'
          AND COLUMN_NAME = 'deleted_at'`
    )
    .get();
  assert.ok(restored, "迁移应当把 deleted_at 补回来");

  // 补列之后软删除要能正常工作，否则这条迁移只是「看起来补上了」。
  await seedLandmarks(testDatabase.database);
  const store = createLandmarkStore(testDatabase.database);
  assert.equal(await store.remove("ximen"), true);
  assert.equal(
    (await store.listEditable()).find((item) => item.id === "ximen"),
    undefined,
    "补列之后软删除应当正常工作"
  );
});

test("被删掉的地点在重新播种后仍然是被删的，且可以恢复", async (context) => {
  const testDatabase = await createTestDatabase({ label: "landmark_tombstone" });
  context.after(() => testDatabase.close());

  const store = createLandmarkStore(testDatabase.database);
  await seedLandmarks(testDatabase.database);

  /*
   * 这条测试是**为一个真实出现的 bug** 写的，不是想象出来的边界。
   *
   * 第一版 `remove()` 直接 `DELETE FROM landmarks WHERE id = ?`，
   * 而播种是按 id 判断「这个默认地点在不在表里」的。删掉一行之后，
   * 播种就认为它「缺」，下次启动把它插回来 —— 管理员删掉的地点
   * 过几天自己复活了，而且只在重新部署后才出现。
   *
   * 探针实测复现：删完再播种，ximen 立刻回来了。
   */
  const removed = await store.remove("ximen");
  assert.equal(removed, true);

  // 行还在表里，只是带了墓碑 —— 这是「播种不会复活它」的机制本身。
  const tombstone = await testDatabase.database
    .prepare("SELECT deleted_at AS deletedAt FROM landmarks WHERE id = ?")
    .get("ximen");
  assert.ok(tombstone, "墓碑行应当仍在表里（否则播种会把它当成缺的）");
  assert.ok(
    (tombstone as { deletedAt: string | null }).deletedAt,
    "墓碑上应当有删除时间"
  );

  await seedLandmarks(testDatabase.database);

  const stillDeleted = await store.listEditable();
  assert.equal(
    stillDeleted.find((item) => item.id === "ximen"),
    undefined,
    "重新播种后它仍然不该出现在可用地点里"
  );

  // 被删的地点也不能参与匹配，否则地图上还会冒出这个点。
  const matching = await store.list();
  assert.equal(
    matching.find((item) => item.id === "ximen"),
    undefined,
    "被删的地点在匹配时也不该出现"
  );

  // 而且重复删除应当报 false（接口据此回 404），而不是假装又删了一次。
  assert.equal(await store.remove("ximen"), false, "重复删除应当返回 false");

  // 误删要能救回来 —— 否则一次误点只能靠改代码或手改数据库。
  assert.equal(await store.restore("ximen"), true);
  const restored = await store.listEditable();
  assert.ok(
    restored.find((item) => item.id === "ximen"),
    "恢复之后应当重新出现在可用地点里"
  );
  // 恢复只该发生一次。
  assert.equal(await store.restore("ximen"), false, "重复恢复应当返回 false");
});

test("后台改坐标 → 发布立刻用新坐标，不需要重启服务", async (context) => {
  const testDatabase = await createTestDatabase({ label: "landmark_flow" });
  context.after(() => testDatabase.close());
  const app = await makeApp(testDatabase.database);
  context.after(() => app.close());

  /*
   * 别名故意用一个本来匹配不到的写法，这样「匹配成功」只可能来自
   * 管理员新加的这一条，不会碰上代码字典里已有的地点。
   */
  const created = await app.inject({
    method: "POST",
    url: "/api/admin/landmarks",
    headers: auth,
    payload: {
      name: "guixun-test-hall",
      aliases: ["验收测试厅"],
      latitude: 40.0055,
      longitude: 116.3311,
      zone: "教学区"
    }
  });
  assert.equal(created.statusCode, 201, `新增应当成功：${created.body}`);
  const { id } = created.json() as { id: string };
  assert.equal(id, "guixun-test-hall");

  const matched = await publishAndRead(app, "验收测试厅");
  assert.equal(matched.latitude, 40.0055, "应当匹配到管理员新加的地点");
  assert.equal(matched.longitude, 116.3311);
  assert.equal(
    matched.source,
    "dictionary",
    "按地名估算出来的来源记 dictionary，不能因为从后台来就升格成 user"
  );

  /*
   * 改坐标之后，**同一个进程**里再发布就该用新坐标。
   *
   * 这条盯的是缓存失效。若 store 的缓存写后不失效，这里拿到的还是旧值 ——
   * 而症状正是「我明明改了，地图上还是老位置」，靠重启才生效。
   */
  const updated = await app.inject({
    method: "PUT",
    url: `/api/admin/landmarks/${id}`,
    headers: auth,
    payload: {
      name: "guixun-test-hall",
      aliases: ["验收测试厅"],
      latitude: 40.0088,
      longitude: 116.3222,
      zone: "教学区"
    }
  });
  assert.equal(updated.statusCode, 200, `修改应当成功：${updated.body}`);

  const afterEdit = await publishAndRead(app, "验收测试厅");
  assert.equal(afterEdit.latitude, 40.0088, "改完坐标应当立刻生效，不需要重启");
  assert.equal(afterEdit.longitude, 116.3222);
});

test("管理员编辑活过「重新部署」：换一个 server 实例仍然读到新值", async (context) => {
  const testDatabase = await createTestDatabase({ label: "landmark_redeploy" });
  context.after(() => testDatabase.close());

  const first = await makeApp(testDatabase.database);
  const created = await first.inject({
    method: "POST",
    url: "/api/admin/landmarks",
    headers: auth,
    payload: {
      name: "guixun-persist-hall",
      aliases: ["持久化测试厅"],
      latitude: 40.0102,
      longitude: 116.3188,
      zone: "教学区"
    }
  });
  assert.equal(created.statusCode, 201, `新增应当成功：${created.body}`);
  /*
   * 这里**不能** `await first.close()`。
   *
   * buildServer 的 onClose 会关掉**共享的那个连接池**，而第二个实例
   * 要连的是同一个库。第一版我照着 `makeApp` 的习惯关了它，第二个
   * 实例启动时报 "Pool is closed" —— 报错位置在 seedLandmarks 里，
   * 看起来像播种的 bug，实际是测试自己把数据库关了。
   *
   * 「重新部署」模拟的是**进程重启**：内存状态清空、播种重跑，
   * 但数据库一直在。
   */
  const second = await makeApp(testDatabase.database);
  context.after(() => second.close());

  const list = await second.inject({
    method: "GET",
    url: "/api/admin/landmarks",
    headers: auth
  });
  assert.equal(list.statusCode, 200);
  const { landmarks } = list.json() as { landmarks: EditableLandmark[] };
  const persisted = landmarks.find((item) => item.id === "guixun-persist-hall");
  assert.ok(persisted, "重新部署后管理员新增的地点应当还在");
  assert.equal(persisted.latitude, 40.0102);

  const matched = await publishAndRead(second, "持久化测试厅");
  assert.equal(matched.latitude, 40.0102, "重新部署后匹配仍应命中管理员的数据");
});

test("坐标校验沿用校园包围盒：越界与 (0,0) 都被拒", async (context) => {
  const testDatabase = await createTestDatabase({ label: "landmark_bounds" });
  context.after(() => testDatabase.close());
  const app = await makeApp(testDatabase.database);
  context.after(() => app.close());

  const cases = [
    // (0,0) 落在几内亚湾，是定位失败的典型返回值。
    { latitude: 0, longitude: 0, why: "定位失败的 (0,0)" },
    // 西藏，明显在校园外。
    { latitude: 29.65, longitude: 91.13, why: "校园外的坐标" },
    // 数组会被 Number 悄悄转成单元素 —— parseCoordinates 明确拒绝。
    { latitude: [40.0055], longitude: 116.3311, why: "数组形式的坐标" },
    { latitude: "abc", longitude: 116.3311, why: "非数字" }
  ];

  for (const item of cases) {
    const response = await app.inject({
      method: "POST",
      url: "/api/admin/landmarks",
      headers: auth,
      payload: {
        name: `guixun-bad-${Math.random().toString(36).slice(2, 8)}`,
        aliases: [],
        latitude: item.latitude,
        longitude: item.longitude,
        zone: "教学区"
      }
    });
    assert.equal(
      response.statusCode,
      400,
      `${item.why} 应当被拒，实际 ${response.statusCode}：${response.body}`
    );
  }

  // 缺坐标也要拒 —— 没有坐标的地点对匹配毫无用处。
  const missing = await app.inject({
    method: "POST",
    url: "/api/admin/landmarks",
    headers: auth,
    payload: { name: "guixun-no-coords", aliases: [], zone: "教学区" }
  });
  assert.equal(missing.statusCode, 400);
});

test("地点字典接口受管理口令保护", async (context) => {
  const testDatabase = await createTestDatabase({ label: "landmark_auth" });
  context.after(() => testDatabase.close());

  const app = await makeApp(testDatabase.database);
  context.after(() => app.close());

  // 没带口令一律 401；漏一个接口就是全库字典可改。
  for (const request of [
    { method: "GET" as const, url: "/api/admin/landmarks" },
    { method: "POST" as const, url: "/api/admin/landmarks" },
    { method: "PUT" as const, url: "/api/admin/landmarks/dongmen" },
    { method: "DELETE" as const, url: "/api/admin/landmarks/dongmen" }
  ]) {
    const response = await app.inject({ ...request, payload: {} });
    assert.equal(
      response.statusCode,
      401,
      `${request.method} ${request.url} 没带口令应当是 401`
    );
  }

  // 未配置 ADMIN_TOKEN 时不能退化成「无需口令」。
  const root = temporaryRoot();
  const unconfigured = await buildServer({
    database: testDatabase.database,
    uploadsDir: path.join(root, "uploads"),
    webDistDir: path.join(root, "web"),
    seed: false,
    loginRequired: false,
    adminAuth: createAdminAuthService({})
  });
  context.after(() => unconfigured.close());

  const response = await unconfigured.inject({
    method: "GET",
    url: "/api/admin/landmarks"
  });
  assert.equal(response.statusCode, 503);
});

test("重名地点会被拒，提示里带上冲突的标识", async (context) => {
  const testDatabase = await createTestDatabase({ label: "landmark_conflict" });
  context.after(() => testDatabase.close());
  const app = await makeApp(testDatabase.database);
  context.after(() => app.close());

  const payload = {
    name: "guixun-conflict-hall",
    aliases: [],
    latitude: 40.0055,
    longitude: 116.3311,
    zone: "教学区"
  };

  const first = await app.inject({
    method: "POST",
    url: "/api/admin/landmarks",
    headers: auth,
    payload
  });
  assert.equal(first.statusCode, 201);

  const second = await app.inject({
    method: "POST",
    url: "/api/admin/landmarks",
    headers: auth,
    payload
  });
  assert.equal(second.statusCode, 409, "同名地点应当报冲突而不是 500");
  assert.match(second.body, /guixun-conflict-hall/, "提示里应当说明是哪个标识冲突了");
});

test("别名会去重，空别名被丢掉", async (context) => {
  const testDatabase = await createTestDatabase({ label: "landmark_alias" });
  context.after(() => testDatabase.close());
  const app = await makeApp(testDatabase.database);
  context.after(() => app.close());

  const created = await app.inject({
    method: "POST",
    url: "/api/admin/landmarks",
    headers: auth,
    payload: {
      name: "guixun-alias-hall",
      // 同一个别名两遍 + 一堆空白。空白别名若原样入库，
      // 归一化后会变成空串，可能匹配上任意输入 —— 必须丢掉。
      aliases: ["别名厅", "别名厅", "   ", "", "alias-hall"],
      latitude: 40.0055,
      longitude: 116.3311,
      zone: "教学区"
    }
  });
  assert.equal(created.statusCode, 201, created.body);

  const list = await app.inject({
    method: "GET",
    url: "/api/admin/landmarks",
    headers: auth
  });
  const { landmarks } = list.json() as { landmarks: EditableLandmark[] };
  const item = landmarks.find((entry) => entry.id === "guixun-alias-hall");
  assert.ok(item);
  assert.deepEqual(
    item.aliases,
    ["别名厅", "alias-hall"],
    "去重并丢掉空白别名"
  );
});
