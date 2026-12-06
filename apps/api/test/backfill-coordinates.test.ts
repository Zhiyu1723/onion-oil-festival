/**
 * 坐标回填的测试。
 *
 * ## 这条测试对应真实发生过的故障
 *
 * 用户在真机上看到「0 个图钉」「2 条信息里没有一条标了位置」，而那两条
 * 的地点写得清清楚楚。原因是自动匹配地点是后来才加上的：
 *   - 灌演示数据的 INSERT 绕过了解析（直接写库）；
 *   - 更早发布的条目 `latitude`/`longitude` 就是 NULL。
 * 两者都表现为「地图上什么都没有」，而数据本身并没有问题。
 *
 * 这里把两种情况都钉住：
 *   1. `seedDemoData` 必须走地点解析，不能插出一堆没坐标的演示数据；
 *   2. `backfillItemCoordinates` 只补 NULL 的行，绝不覆盖已有坐标。
 *
 * 第 2 点尤其重要：**已有坐标可能是用户在地图上亲手选的精确点**，
 * 回填若把它改成字典估算值，就是把「精确」降级成「百米误差」，
 * 而且用户不会知道。所以测试里专门造一行非 NULL 的坐标来验它没被碰。
 */
import assert from "node:assert/strict";
import test, { after } from "node:test";
import {
  backfillItemCoordinates,
  seedDemoData
} from "../src/db.js";
import {
  createTestDatabase,
  describeTestDatabaseRequirement
} from "./helpers/test-database.js";

type TestDatabase = Awaited<ReturnType<typeof createTestDatabase>>;

/*
 * 收集所有建过的库，最后统一关闭。
 *
 * 不能只留「最后一个」的引用：`createTestDatabase` 会开一个连接池，
 * 每个用例各建一个库，早先那些池没人关，Node 进程就不退出 ——
 * 表现为「测试全绿但命令一直挂着」，很容易被误当成测试卡死。
 * 这个坑在别处也踩过（见 test-database.ts 里 close() 的注释）。
 */
const databases: TestDatabase[] = [];

after(async () => {
  for (const database of databases) {
    await database.close();
  }
});

/** 每个用例一张干净的表；用完就换，避免互相污染。 */
async function freshDatabase(label: string): Promise<TestDatabase> {
  const database = await createTestDatabase({ label });
  databases.push(database);
  return database;
}

/** 造一条只给地点文字、不给坐标的条目。 */
async function insertWithoutCoordinates(
  database: TestDatabase["database"],
  location: string
): Promise<string> {
  const id = `no-coord-${Math.random().toString(36).slice(2, 8)}`;
  await database
    .prepare(
      `
      INSERT INTO items (
        id, owner_user_id, type, title, category, location, occurred_at,
        description, contact_owner, status, created_at, updated_at
      ) VALUES (?, ?, 'lost', '测试条目', '其他', ?, ?, '用于测试的条目描述。', '13800000000', 'open', ?, ?)
      `
    )
    .run(
      id,
      "test-owner",
      location,
      new Date().toISOString(),
      new Date().toISOString(),
      new Date().toISOString()
    );
  return id;
}

test("演示数据自带坐标，地图上不会是空的", async (t) => {
  let database: TestDatabase;
  try {
    database = await freshDatabase("seedcoords");
  } catch {
    t.skip(describeTestDatabaseRequirement());
    return;
  }

  await seedDemoData(database.database);

  const rows = (await database.database
    .prepare(
      "SELECT id, location, latitude, longitude, coordinate_source FROM items"
    )
    .all()) as Array<{
    id: string;
    location: string;
    latitude: number | null;
    longitude: number | null;
    coordinate_source: string | null;
  }>;

  assert.ok(rows.length > 0, "演示数据应当被灌进去");

  for (const row of rows) {
    assert.ok(
      row.latitude !== null && row.longitude !== null,
      `演示条目「${row.location}」应当有坐标，否则地图上就是一个洞`
    );
    assert.equal(
      row.coordinate_source,
      "dictionary",
      "演示数据的坐标是字典估算，不能记成发布者选点"
    );
  }
});

test("回填只补没有坐标的行，绝不覆盖已有坐标", async (t) => {
  let database: TestDatabase;
  try {
    database = await freshDatabase("backfill");
  } catch {
    t.skip(describeTestDatabaseRequirement());
    return;
  }
  const db = database.database;

  // 一行完全没有坐标。
  const missingId = await insertWithoutCoordinates(db, "六教");

  /*
   * 一行**已经有坐标**，且是用户亲手选的那种精度（小数点后 6 位）。
   * 它同时也是「地点文字能匹配上」的（六教），所以如果回填不看
   * 坐标是否为空，它一定会被改成字典里那两位小数的值 —— 必须验它没变。
   */
  const keptId = await insertWithoutCoordinates(db, "六教");
  const pickedLatitude = 40.003712;
  const pickedLongitude = 116.328941;
  await db
    .prepare(
      "UPDATE items SET latitude = ?, longitude = ?, coordinate_source = 'user' WHERE id = ?"
    )
    .run(pickedLatitude, pickedLongitude, keptId);

  // 一行地点匹配不上：应当保持 NULL，而不是被猜一个位置。
  const unmatchableId = await insertWithoutCoordinates(db, "完全编不出来的地方");

  const result = await backfillItemCoordinates(db);
  assert.equal(result.filled, 1, "只应补上那一条缺坐标的");
  assert.equal(result.remaining, 1, "匹配不上的那一条应当仍是缺坐标");

  const missing = (await db
    .prepare("SELECT latitude, longitude, coordinate_source FROM items WHERE id = ?")
    .get(missingId)) as {
    latitude: number | null;
    longitude: number | null;
    coordinate_source: string | null;
  };
  assert.ok(missing.latitude !== null && missing.longitude !== null, "缺坐标的应当被补上");
  assert.equal(missing.coordinate_source, "dictionary", "补上的是估算坐标");

  const kept = (await db
    .prepare("SELECT latitude, longitude, coordinate_source FROM items WHERE id = ?")
    .get(keptId)) as {
    latitude: number;
    longitude: number;
    coordinate_source: string;
  };
  assert.equal(
    kept.latitude,
    pickedLatitude,
    "用户亲手选的纬度绝不能被估算值覆盖"
  );
  assert.equal(kept.longitude, pickedLongitude, "经度同理");
  assert.equal(kept.coordinate_source, "user", "来源也不该被改动");

  const unmatchable = (await db
    .prepare("SELECT latitude, longitude FROM items WHERE id = ?")
    .get(unmatchableId)) as { latitude: number | null; longitude: number | null };
  assert.equal(unmatchable.latitude, null, "匹配不上时必须留空，不能猜一个位置");
  assert.equal(unmatchable.longitude, null);
});

test("已经跑过一次之后，再跑一次只会补上新出现的缺口", async (t) => {
  /*
   * ## 这条替代了原先那个「并发守卫」用例
   *
   * 原来想验 UPDATE 上的 `AND latitude IS NULL` 守卫，但那个守卫**不可观测**：
   * 回填自己的 SELECT 名单里本来就只有 NULL 行，守卫恒真；
   * 而真出竞态时，对方写入落在本事务快照之外，守卫照样命中、照样覆盖 ——
   * 也就是说它挡不住任何东西。子虚乌有的守卫不值得用一个测试去假装验证。
   *
   * 现在改成事务，「读到 NULL 然后写」不再有窗口给别人插进来。这条用例
   * 转而验证**真正可观测、也真正重要的行为**：
   *   - 第一轮补上旧的缺口；
   *   - 第二轮不碰已补好的行（幂等，也顺便证明不会覆盖）；
   *   - 但第二轮**能**补上第一轮之后新出现的缺口。
   *
   * 最后一条尤其要紧：回填只应当跳过「已经有坐标」的行，
   * 不能变成「跑过一次就永久不再补」—— 那样新来的老式上报又会没有位置。
   */
  let database: TestDatabase;
  try {
    database = await freshDatabase("backfillrounds");
  } catch {
    t.skip(describeTestDatabaseRequirement());
    return;
  }
  const db = database.database;

  const firstId = await insertWithoutCoordinates(db, "六教");
  const firstResult = await backfillItemCoordinates(db);
  assert.equal(firstResult.filled, 1, "第一轮应当补上那条");
  assert.equal(firstResult.remaining, 0);

  const afterFirst = (await db
    .prepare("SELECT latitude, longitude, coordinate_source FROM items WHERE id = ?")
    .get(firstId)) as { latitude: number; longitude: number; coordinate_source: string };

  // 第二轮之前又来了一条没有坐标的。
  const secondId = await insertWithoutCoordinates(db, "图书馆");
  const secondResult = await backfillItemCoordinates(db);
  assert.equal(secondResult.filled, 1, "第二轮应当补上新出现的那条");

  const stillFirst = (await db
    .prepare("SELECT latitude, longitude, coordinate_source FROM items WHERE id = ?")
    .get(firstId)) as { latitude: number; longitude: number; coordinate_source: string };
  assert.equal(
    stillFirst.latitude,
    afterFirst.latitude,
    "第一轮补好的行不应被第二轮改写"
  );
  assert.equal(stillFirst.longitude, afterFirst.longitude);
  assert.equal(stillFirst.coordinate_source, "dictionary");

  const second = (await db
    .prepare("SELECT latitude, longitude FROM items WHERE id = ?")
    .get(secondId)) as { latitude: number | null; longitude: number | null };
  assert.ok(
    second.latitude !== null && second.longitude !== null,
    "第二轮新出现的缺口应当被补上"
  );
});

test("没有缺失坐标时回填是空操作", async (t) => {
  let database: TestDatabase;
  try {
    database = await freshDatabase("backfillnoop");
  } catch {
    t.skip(describeTestDatabaseRequirement());
    return;
  }

  await seedDemoData(database.database);

  // 演示数据已经自带坐标，所以这一次应当什么都不用补。
  const result = await backfillItemCoordinates(database.database);
  assert.equal(result.filled, 0);
  assert.equal(result.remaining, 0);
});

test("重复回填不会反复改写（幂等）", async (t) => {
  let database: TestDatabase;
  try {
    database = await freshDatabase("backfillidem");
  } catch {
    t.skip(describeTestDatabaseRequirement());
    return;
  }
  const db = database.database;

  await insertWithoutCoordinates(db, "六教");

  const first = await backfillItemCoordinates(db);
  assert.equal(first.filled, 1);

  // 第二次：已经没有 NULL 行了，必须什么都不做。
  const second = await backfillItemCoordinates(db);
  assert.equal(second.filled, 0, "第二次不该再改任何东西");
  assert.equal(second.remaining, 0);
});

test("回填结果会报出匹配不上的地点文字，供启动日志诊断", async (t) => {
  /*
   * 起因：线上第一次部署时日志只有「坐标回填：补上 0 条，仍有 3 条未能匹配到地点」。
   * 这句话**说明不了任何可行动的信息** —— 不知道是哪 3 条、该往字典里补什么，
   * 只能去导 CSV 一条条对。所以结果里要把地点文字带出来。
   *
   * 同时守住去重：同一条地点文字被多个人填过时，不该重复刷屏。
   */
  let database: TestDatabase;
  try {
    database = await freshDatabase("backfillunmatched");
  } catch {
    t.skip(describeTestDatabaseRequirement());
    return;
  }
  const db = database.database;

  await insertWithoutCoordinates(db, "六教");
  await insertWithoutCoordinates(db, "五道口购物中心");
  await insertWithoutCoordinates(db, "五道口购物中心");
  await insertWithoutCoordinates(db, "中关村地铁站");

  const result = await backfillItemCoordinates(db);

  assert.equal(result.filled, 1, "「六教」应当能补上");
  assert.equal(result.remaining, 3, "三条校外地点匹配不上");
  /*
   * 去重后是 2 个不同的地名，不是 3 条记录。
   *
   * 这里排序后再比：`SELECT` 的行序本来就没有保证，
   * 直接断言数组顺序等于假设数据库会按插入顺序返回，是测试自己造的脆弱点。
   * 这条测试要守的是「内容对且去重」，与顺序无关。
   */
  assert.deepEqual(
    [...result.unmatchedLocations].sort(),
    ["中关村地铁站", "五道口购物中心"].sort(),
    "应当只列出匹配不上的地点文字，且去重"
  );
});
