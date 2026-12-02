import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type AppDatabase = DatabaseSync;

const SCHEMA = `
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('lost', 'found')),
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    location TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    description TEXT NOT NULL,
    contact_owner TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open'
      CHECK (status IN ('open', 'contacted', 'closed')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS item_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    sort_position INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS claims (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    applicant_user_id TEXT NOT NULL,
    claim_description TEXT NOT NULL,
    applicant_contact TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'contacted')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (item_id, applicant_user_id)
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    openid TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user
    ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires
    ON sessions(expires_at);

  CREATE INDEX IF NOT EXISTS idx_items_status_created
    ON items(status, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_items_type_category
    ON items(type, category);
  CREATE INDEX IF NOT EXISTS idx_claims_item
    ON claims(item_id, created_at DESC);
`;

export function openDatabase(databasePath: string): AppDatabase {
  if (databasePath !== ":memory:") {
    mkdirSync(path.dirname(databasePath), { recursive: true });
  }

  const database = new DatabaseSync(databasePath);
  database.exec("PRAGMA journal_mode = WAL;");
  database.exec("PRAGMA busy_timeout = 5000;");
  database.exec(SCHEMA);
  return database;
}

export function seedDemoData(database: AppDatabase): void {
  const count = database.prepare("SELECT COUNT(*) AS count FROM items").get() as {
    count: number;
  };

  if (count.count > 0) {
    return;
  }

  const now = Date.now();
  const iso = (daysAgo: number, hoursAgo = 0) =>
    new Date(now - daysAgo * 86_400_000 - hoursAgo * 3_600_000).toISOString();

  const insert = database.prepare(`
    INSERT INTO items (
      id, owner_user_id, type, title, category, location, occurred_at,
      description, contact_owner, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const samples = [
    {
      id: "demo-lost-card",
      type: "lost",
      title: "深绿色卡包，内有校园卡",
      category: "证件卡包",
      location: "一教 A 座二层自习区",
      occurredAt: iso(0, 5),
      description:
        "卡包外侧有一条细金色拉链，里面有一张校园卡和一张公交卡。可能在靠窗第三排附近遗失。",
      status: "open"
    },
    {
      id: "demo-found-card",
      type: "found",
      title: "拾到一只深绿色卡包",
      category: "证件卡包",
      location: "一教 A 座二层自习区",
      occurredAt: iso(0, 3),
      description:
        "卡包外侧有一条细金色拉链，里面有校园卡和公交卡。领取时请说明夹层中的另一件物品。",
      status: "open"
    },
    {
      id: "demo-found-umbrella",
      type: "found",
      title: "拾到一把黑色长柄雨伞",
      category: "衣物",
      location: "图书馆南门伞架",
      occurredAt: iso(1, 2),
      description:
        "伞柄上缠着一圈褪色红绳，伞面内侧有一小块蓝色补丁。请在申请中说明更多细节。",
      status: "open"
    },
    {
      id: "demo-lost-earbuds",
      type: "lost",
      title: "白色无线耳机充电盒",
      category: "电子设备",
      location: "东区食堂一层",
      occurredAt: iso(2, 4),
      description:
        "充电盒背面贴了一张浅黄色小猫贴纸，盒盖侧面有一道细划痕。",
      status: "contacted"
    },
    {
      id: "demo-found-book",
      type: "found",
      title: "一本写满批注的《数据结构》",
      category: "书籍资料",
      location: "二教 204 教室后排",
      occurredAt: iso(3, 1),
      description:
        "书里夹着一张手写书签，扉页姓名被遮挡。请说出书签上的图案和扉页姓氏。",
      status: "open"
    }
  ] as const;

  database.exec("BEGIN");
  try {
    for (const sample of samples) {
      const createdAt = iso(0, 1);
      insert.run(
        sample.id,
        `seed-owner-${sample.id}`,
        sample.type,
        sample.title,
        sample.category,
        sample.location,
        sample.occurredAt,
        sample.description,
        "13800000000",
        sample.status,
        createdAt,
        createdAt
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}
