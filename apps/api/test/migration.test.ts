/**
 * 增量列迁移的集成测试。
 *
 * ## 为什么这个测试必须连真实数据库
 *
 * `applyColumnMigrations` 的正确性完全取决于两件只有真库才能回答的事：
 *   1. `information_schema.COLUMNS` 查询在这个 MySQL/MariaDB 版本上的
 *      实际行为（列名大小写、TABLE_SCHEMA 的取值方式）；
 *   2. `ALTER TABLE ADD COLUMN` 在这个版本上能否执行、DDL 是否合法。
 *
 * 用 mock 测等于把这两个未知数都假设掉，那测的就不是迁移了。
 *
 * ## 模拟的是真实故障场景
 *
 * 云托管上已经有一个**没有坐标列**的 items 表。往 SCHEMA 里加列对它无效
 * （`CREATE TABLE IF NOT EXISTS` 不会补列），所以必须有迁移。
 * 这个测试就是把这个场景搭出来：先造一个旧结构的表，再跑迁移。
 */
import assert from "node:assert/strict";
import test, { after } from "node:test";
import {
  applyColumnMigrations,
  applyColumnTypeMigrations,
  applyIndexMigrations
} from "../src/db.js";
import {
  createTestDatabase,
  describeTestDatabaseRequirement
} from "./helpers/test-database.js";

let testDatabase: Awaited<ReturnType<typeof createTestDatabase>> | null = null;

after(async () => {
  await testDatabase?.close();
});

/** 列出某张表当前的列名。 */
async function columnsOf(
  database: NonNullable<typeof testDatabase>["database"],
  table: string
): Promise<string[]> {
  const rows = (await database
    .prepare(
      `SELECT COLUMN_NAME AS name
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`
    )
    .all(table)) as Array<{ name: string }>;
  return rows.map((r) => r.name.toLowerCase());
}

test("旧结构的表会被补上坐标列", async (t) => {
  try {
    testDatabase = await createTestDatabase({ label: "migration" });
  } catch (error) {
    t.skip(describeTestDatabaseRequirement());
    return;
  }
  const database = testDatabase.database;

  // 1. 造一张「旧版本」的表：有全部老字段，但没有 latitude/longitude。
  //
  //    重建 items 前必须摘掉外键检查并清掉引用它的表：item_images 与 claims
  //    都有指向 items 的外键，直接 DROP 会报
  //    「Cannot delete or update a parent row: a foreign key constraint fails」。
  //    （第一版就是漏了这步。）
  await database.exec("SET FOREIGN_KEY_CHECKS = 0");
  await database.exec("DROP TABLE IF EXISTS claims");
  await database.exec("DROP TABLE IF EXISTS item_images");
  await database.exec("DROP TABLE IF EXISTS items");
  await database.exec(`
    CREATE TABLE items (
      id VARCHAR(64) NOT NULL,
      owner_user_id VARCHAR(128) NOT NULL,
      type VARCHAR(16) NOT NULL,
      title VARCHAR(255) NOT NULL,
      category VARCHAR(64) NOT NULL,
      location VARCHAR(255) NOT NULL,
      occurred_at VARCHAR(32) NOT NULL,
      description TEXT NOT NULL,
      contact_owner VARCHAR(255) NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'open',
      created_at VARCHAR(32) NOT NULL,
      updated_at VARCHAR(32) NOT NULL,
      closed_at VARCHAR(32) NULL,
      PRIMARY KEY (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await database.exec("SET FOREIGN_KEY_CHECKS = 1");

  const before = await columnsOf(database, "items");
  assert.ok(
    !before.includes("latitude"),
    "前置条件：旧表不应有 latitude 列"
  );

  // 2. 旧表里放一行数据，确认迁移不会丢数据。
  await database
    .prepare(
      `INSERT INTO items (id, owner_user_id, type, title, category, location,
         occurred_at, description, contact_owner, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      "legacy-1",
      "owner-1",
      "lost",
      "旧数据",
      "证件卡包",
      "六教",
      "2026-01-01T00:00:00.000Z",
      "迁移前就存在的一行",
      "联系方式",
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z"
    );

  // 3. 跑迁移。
  await applyColumnMigrations(database);
  await applyColumnTypeMigrations(database);
  await applyIndexMigrations(database);

  const after = await columnsOf(database, "items");
  assert.ok(after.includes("latitude"), "迁移后应有 latitude 列");
  assert.ok(after.includes("longitude"), "迁移后应有 longitude 列");
  assert.ok(after.includes("nfc_asset_id"), "迁移后应有 NFC 关联列");

  const textColumns = (await database
    .prepare(
      `SELECT COLUMN_NAME AS name, DATA_TYPE AS dataType
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'items'
          AND COLUMN_NAME IN ('title', 'location', 'contact_owner')`
    )
    .all()) as Array<{ name: string; dataType: string }>;
  assert.equal(textColumns.length, 3);
  for (const column of textColumns) {
    assert.equal(
      column.dataType.toLowerCase(),
      "text",
      `${column.name} 应扩成 TEXT，发布时才不会撞上 VARCHAR(255) 的硬上限`
    );
  }
  const nfcIndex = await database
    .prepare(
      `SELECT INDEX_NAME AS name FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'items'
         AND INDEX_NAME = 'uq_items_nfc_finder'`
    )
    .get();
  assert.ok(nfcIndex, "老库也应补上 NFC 防重复索引");

  // 4. 旧数据必须还在，且新列的值为 NULL（而不是 0 —— 0 是有效坐标，
  //    会被空间逻辑当成「真的在几内亚湾附近」）。
  const row = (await database
    .prepare("SELECT title, latitude, longitude FROM items WHERE id = ?")
    .get("legacy-1")) as
    | { title: string; latitude: unknown; longitude: unknown }
    | undefined;

  assert.ok(row, "旧数据不应在迁移中丢失");
  assert.equal(row.title, "旧数据");
  assert.equal(
    row.latitude,
    null,
    "新列在旧数据上必须是 NULL，不能是 0"
  );
  assert.equal(row.longitude, null);
});

test("迁移是幂等的：重复执行不报错也不改结构", async (t) => {
  if (!testDatabase) {
    t.skip(describeTestDatabaseRequirement());
    return;
  }
  const database = testDatabase.database;

  // 已经跑过一次迁移了，再跑两次。
  await applyColumnMigrations(database);
  await applyColumnMigrations(database);
  await applyColumnTypeMigrations(database);
  await applyColumnTypeMigrations(database);
  await applyIndexMigrations(database);
  await applyIndexMigrations(database);

  const columns = await columnsOf(database, "items");
  const latCount = columns.filter((c) => c === "latitude").length;
  assert.equal(latCount, 1, "latitude 列不应被重复添加");
});

test("迁移后可以写入并读回坐标", async (t) => {
  if (!testDatabase) {
    t.skip(describeTestDatabaseRequirement());
    return;
  }
  const database = testDatabase.database;

  await database
    .prepare("UPDATE items SET latitude = ?, longitude = ? WHERE id = ?")
    .run(40.0034, 116.3288, "legacy-1");

  const row = (await database
    .prepare("SELECT latitude, longitude FROM items WHERE id = ?")
    .get("legacy-1")) as
    | { latitude: number; longitude: number }
    | undefined;

  assert.ok(row);
  // DOUBLE 会有浮点误差，用容差比较而不是相等。
  assert.ok(
    Math.abs(row.latitude - 40.0034) < 1e-9,
    `纬度读回不一致：${row.latitude}`
  );
  assert.ok(
    Math.abs(row.longitude - 116.3288) < 1e-9,
    `经度读回不一致：${row.longitude}`
  );
});
