import mysql from "mysql2/promise";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { resolveLocationInput, type CampusLandmark } from "./landmarks.js";

/**
 * 数据访问层：MySQL 连接池 + 一个与原先 `node:sqlite` 形状一致的薄封装。
 *
 * ## 为什么不直接用 mysql2 的 API
 *
 * 这个项目原先用 Node 24 内置的 `node:sqlite`，代码里有 74 处
 * `database.prepare(sql).get()/.all()/.run()` 调用。微信云托管
 * **不支持挂载硬盘**，SQLite 文件无法持久化，必须换云数据库（只提供 MySQL）。
 *
 * 迁移时最大的风险不是 SQL 方言，而是**调用点太多**。因此这里刻意保留了
 * 原来的方法名与签名，只把它们改成异步的：
 *
 *   - `prepare(sql)` 仍然返回带 `.get()` / `.all()` / `.run()` 的对象
 *   - `exec(sql)` 仍然用于执行 schema 这种多语句脚本
 *   - 调用点只需要加 `await`，查询逻辑一行都不用重写
 *
 * 这样改动可机械核对（见 test/mysql-adapter.test.ts 的方言断言），
 * 比手写 74 处新查询安全得多。
 *
 * ## SQL 方言差异（已在本文件与 schema 里处理）
 *
 * | SQLite | MySQL | 处理方式 |
 * |---|---|---|
 * | `INTEGER PRIMARY KEY AUTOINCREMENT` | `BIGINT AUTO_INCREMENT` | schema 已改 |
 * | `PRAGMA ...` | 无 | 删除 |
 * | 部分唯一索引 | `UNIQUE KEY` | schema 已改 |
 * | `COUNT(*)` 返回 number | 默认返回 string | `bigNumberStrings: false` + `supportBigNumbers` |
 * | 事务 | `START TRANSACTION` | 见 `transaction()` |
 */

/** 允许的值类型（mysql2 会拒绝 undefined）。 */
export type SqlValue = string | number | bigint | boolean | Date | null | Buffer;

export interface RunResult {
  /** 受影响行数。 */
  changes: number;
  /**
   * 自增主键。MySQL 的 `insertId` 在无自增列时是 0，
   * 与 SQLite 的 `lastInsertRowid` 语义相近，因此保留这个名字方便对照。
   */
  lastInsertRowid: number;
}

export interface Statement {
  get(...params: SqlValue[]): Promise<unknown>;
  all(...params: SqlValue[]): Promise<unknown[]>;
  run(...params: SqlValue[]): Promise<RunResult>;
}

export interface AppDatabase {
  prepare(sql: string): Statement;
  exec(sql: string): Promise<void>;
  /** 在单个连接上跑一个事务；回调抛错则回滚。 */
  transaction<T>(work: (tx: AppDatabase) => Promise<T>): Promise<T>;
  /** 关闭连接池。 */
  close(): Promise<void>;
  /**
   * 底层连接池。仅供需要显式事务或批量写入的少数场景使用；
   * 一般代码请用 `prepare()`。
   */
  readonly pool: Pool;
}

/**
 * `?` 占位符计数。
 *
 * 只用于「参数个数与占位符不匹配」的早期报错——MySQL 对这种错误
 * 的提示很含糊（常常只说参数类型不对），提前拦住能省很多排查时间。
 * 跳过字符串字面量里的 `?`，避免把 `WHERE title = '?'` 误判成占位符。
 */
function countPlaceholders(sql: string): number {
  let count = 0;
  let quote: string | null = null;
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index];
    if (quote) {
      if (char === "\\") {
        index += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (char === "?") {
      count += 1;
    }
  }
  return count;
}

function assertParams(sql: string, params: SqlValue[]): void {
  const expected = countPlaceholders(sql);
  if (expected !== params.length) {
    throw new Error(
      `SQL 占位符与参数个数不一致：需要 ${expected} 个，实际给了 ${params.length} 个。\nSQL: ${sql.trim().slice(0, 200)}`
    );
  }
}

function createStatement(executor: Pool | PoolConnection, sql: string): Statement {
  return {
    async get(...params: SqlValue[]) {
      assertParams(sql, params);
      const [rows] = await executor.query<RowDataPacket[]>(sql, params);
      return rows[0];
    },
    async all(...params: SqlValue[]) {
      assertParams(sql, params);
      const [rows] = await executor.query<RowDataPacket[]>(sql, params);
      return rows;
    },
    async run(...params: SqlValue[]) {
      assertParams(sql, params);
      const [result] = await executor.query(sql, params);
      const header = result as { affectedRows?: number; insertId?: number };
      return {
        changes: header.affectedRows ?? 0,
        lastInsertRowid: header.insertId ?? 0
      };
    }
  };
}

function wrap(executor: Pool | PoolConnection): AppDatabase {
  // 关闭要幂等：`buildServer` 注册的 onClose 会关连接池，测试可能也会显式
  // 关一次。第二次关闭会抛 "Can't add new command when connection is in
  // closed state"，而它发生在清理阶段，很容易被当成测试本身失败。
  let closed = false;

  return {
    prepare: (sql) => createStatement(executor, sql),
    async exec(sql) {
      await executor.query(sql);
    },
    async transaction<T>(work: (tx: AppDatabase) => Promise<T>): Promise<T> {
      const connection = await (executor as Pool).getConnection();
      try {
        await connection.beginTransaction();
        const result = await work(wrap(connection));
        await connection.commit();
        return result;
      } catch (error) {
        // 回滚失败不应掩盖原始错误，因此单独吞掉回滚异常并保留 error。
        try {
          await connection.rollback();
        } catch {
          // 连接已断时回滚会失败；原始错误更重要。
        }
        throw error;
      } finally {
        connection.release();
      }
    },
    async close() {
      if (closed) {
        return;
      }
      closed = true;
      await (executor as Pool).end();
    },
    pool: executor as Pool
  };
}

export interface DatabaseConfig {
  /**
   * 连接串。微信云托管会在模板部署时注入 `MYSQL_ADDRESS`，
   * 格式形如 `10.0.0.1:3306`（不带协议前缀）。
   */
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/**
 * 从环境变量解析数据库配置。
 *
 * 云托管注入的 `MYSQL_ADDRESS` 是 `host:port` 形式，**没有协议前缀**，
 * 直接塞给 `host` 会连不上；这里显式拆分。
 */
export function parseDatabaseAddress(rawAddress: string): {
  host: string;
  port: number;
} {
  const address = rawAddress.trim();
  if (!address) {
    throw new Error("MYSQL_ADDRESS 为空");
  }

  // 容错：有人会写成 mysql://host:port 或 http://host:port
  const withoutScheme = address.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  // 去掉可能的路径部分，再按最后一个冒号拆主机与端口
  // （IPv6 字面量会带多个冒号，因此取最后一段作为端口）。
  const hostAndPort = withoutScheme.split("/")[0] ?? "";
  const separator = hostAndPort.lastIndexOf(":");
  const host = (separator === -1 ? hostAndPort : hostAndPort.slice(0, separator)).trim();
  const portText = separator === -1 ? "" : hostAndPort.slice(separator + 1).trim();

  if (!host) {
    throw new Error(`无法从 MYSQL_ADDRESS 解析出主机名："${rawAddress}"`);
  }

  const port = portText ? Number.parseInt(portText, 10) : 3306;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`MYSQL_ADDRESS 里的端口不合法："${rawAddress}"`);
  }

  return { host, port };
}

export function readDatabaseConfig(
  environment: NodeJS.ProcessEnv = process.env
): DatabaseConfig {
  const address = environment.MYSQL_ADDRESS?.trim() ?? "";
  if (!address) {
    throw new Error(
      "缺少 MYSQL_ADDRESS 环境变量。微信云托管使用模板部署会自动注入；" +
        "手动开通 MySQL 时请到「云托管控制台 → MySQL」复制内网地址，" +
        "并配置 MYSQL_ADDRESS / MYSQL_USERNAME / MYSQL_PASSWORD 三个变量。"
    );
  }

  const { host, port } = parseDatabaseAddress(address);
  const user = environment.MYSQL_USERNAME?.trim() ?? "";
  if (!user) {
    throw new Error("缺少 MYSQL_USERNAME 环境变量");
  }

  return {
    host,
    port,
    user,
    password: environment.MYSQL_PASSWORD ?? "",
    database: environment.MYSQL_DATABASE?.trim() || "lost_and_found"
  };
}

/**
 * 写入演示数据。
 *
 * 只在 items 为空时插入。注意云托管上容器会被频繁重建，
 * 因此这个函数只在显式要求时才应调用（门禁开启时不灌数据，
 * 否则「清空数据」之后一重启就又被灌满）。
 */
export async function seedDemoData(database: AppDatabase): Promise<void> {
  const count = (await database
    .prepare("SELECT COUNT(*) AS count FROM items")
    .get()) as { count: number } | undefined;

  if (count && Number(count.count) > 0) {
    return;
  }

  const now = Date.now();
  const iso = (daysAgo: number, hoursAgo = 0) =>
    new Date(now - daysAgo * 86_400_000 - hoursAgo * 3_600_000).toISOString();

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

  const createdAt = iso(0, 1);

  // 事务：任一条失败就整体回滚，避免留下半套演示数据。
  await database.transaction(async (tx) => {
    const statement = tx.prepare(`
      INSERT INTO items (
        id, owner_user_id, type, title, category, location, occurred_at,
        description, contact_owner, status, created_at, updated_at,
        latitude, longitude, coordinate_source
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const sample of samples) {
      /*
       * 演示数据也必须走地点匹配。
       *
       * 这些 INSERT 直接写库、不经过 `POST /api/items`，所以以前拿不到坐标 ——
       * 结果是**灌了一整套演示数据，地图上却一个图钉都没有**，而「附近」
       * 也永远是空的。演示数据的全部意义就是展示地图，这个缺口把首页
       * 最显眼的功能变成了空壳。
       *
       * 匹配不上就抛出，而不是留空：演示数据是我们自己写的地点字符串，
       * 认不出来说明字典缺了这个地名（或者字符串写错了）—— 那种情况应当
       * 在启动时就炸掉，而不是等到有人打开地图才发现少了一个点。
       *
       * 这里**刻意不传**管理员维护的那份字典，用代码里的常量。
       * 因为这段自检的意义正是「演示数据用到的地名，代码字典必须都有」——
       * 那是我们对自己的样例数据负责，不该依赖线上表里恰好有。
       * 传了表的话，管理员删掉一个地点就会让启动直接崩，而演示数据
       * 和运营数据本来是两件事。
       */
      const resolved = resolveLocationInput(sample.location);
      if (!resolved) {
        throw new Error(
          `演示数据的地点「${sample.location}」（条目 ${sample.id}）在校园地名库里查不到。` +
            "请补进 apps/api/src/landmarks.ts，或把地点改成库里已有的写法。"
        );
      }

      await statement.run(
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
        createdAt,
        resolved.coordinates.latitude,
        resolved.coordinates.longitude,
        // 演示数据的坐标一律是字典估算，绝不能记成 user ——
        // 那会让地图把它们画成「发布者亲手选的点」，而事实并非如此。
        "dictionary"
      );
    }
  });
}

/**
 * 给「有地点文字、但没有坐标」的老数据补上坐标。
 *
 * ## 为什么需要
 *
 * 自动匹配地点是后来才加上的。在此之前发布的条目只有地点文字，
 * `latitude`/`longitude` 是 NULL —— 于是**它们在地图上一条都不显示**，
 * 而发布者明明填了清楚的地点。用户看到的现象正是
 * 「2 条信息里没有一条标了位置」，即使那两条的地点写得很具体。
 *
 * 补匹配只做一次、只针对 NULL 的行，所以：
 *   - 不会覆盖任何已有的坐标（尤其不会覆盖用户亲手选的精确点）；
 *   - 重启时重复调用也不会反复改写（没有 NULL 行时就什么都不做）。
 *
 * 匹配不上的行保持 NULL：猜一个位置比留空更糟（留空至少是诚实的）。
 *
 * ## 为什么整个循环放在一个事务里
 *
 * 最初的写法是「先 SELECT 出缺坐标的行，再逐行 UPDATE」，并在 UPDATE 上
 * 加 `AND latitude IS NULL` 当守卫，防「SELECT 之后、UPDATE 之前别人刚好
 * 写上了坐标」。那个守卫其实**够不着**，给的是虚假的安全感：
 *
 *   - 真出竞态时，对方的写入落在本事务的快照之外，UPDATE 仍按旧版本判断，
 *     守卫照样命中，于是照样覆盖；
 *   - 没有竞态时，那份 SELECT 名单里本来就只有 NULL 行，守卫恒真、什么
 *     都没挡住。
 *
 * 改成事务之后，SELECT 与所有 UPDATE 在同一个连接里跑完，「读到 NULL
 * 然后写」这段不再有窗口给别人插进来 —— 竞态从设计上消失，不靠守卫兜。
 * 代价是启动时多占一个连接几毫秒，相对「悄悄改掉用户亲手选的点」完全值得。
 *
 * @returns `filled`＝本轮真正写进坐标的行数（取自 UPDATE 的影响行数，
 *   不是「遍历了几行」）；`remaining`＝**开始时**缺坐标、且本轮没补成的
 *   行数，是起始快照的语义，不是跑完后库里的实时缺口；
 *   `unmatchedLocations`＝那 `remaining` 行里**匹配不上的地点文字**（去重、
 *   上限 10 条）。加这个字段是因为线上只报了「仍有 3 条」，谁也看不出
 *   是哪 3 条、该往字典里补什么 —— 排查的人只能去导 CSV。
 */
export interface BackfillResult {
  filled: number;
  remaining: number;
  /** 匹配不上的地点文字，已去重、已截断。仅用于启动日志诊断。 */
  unmatchedLocations: string[];
}

/** 日志里最多列出几个没匹配上的地点，避免一次刷出几百行。 */
const MAX_LOGGED_UNMATCHED = 10;

export async function backfillItemCoordinates(
  database: AppDatabase,
  landmarks?: CampusLandmark[]
): Promise<BackfillResult> {
  return await database.transaction(async (tx) => {
    const missing = (await tx
      .prepare(
        "SELECT id, location FROM items WHERE latitude IS NULL OR longitude IS NULL"
      )
      .all()) as Array<{ id: string; location: string }>;

    if (missing.length === 0) {
      return { filled: 0, remaining: 0, unmatchedLocations: [] };
    }

    let filled = 0;
    const unmatched = new Set<string>();
    for (const item of missing) {
      /*
       * 回填也走**管理员维护的那份字典**（`landmarks` 表）。
       *
       * 这一点很关键：管理员在后台补了一个地点，本来只填了 NULL 坐标的
       * 历史条目也应该跟着受益 —— 否则「我加了这个地点，可地图上那条
       * 还是没位置」会变成一个看上去像没生效的 bug。
       */
      const resolved = resolveLocationInput(item.location, landmarks);
      if (!resolved) {
        const text = (item.location ?? "").trim();
        if (text) unmatched.add(text);
        continue;
      }

      /*
       * 计数必须看**真实影响的行数**，而不是「遍历了几行」。
       *
       * 之前这里是 `filled += 1`，于是把「匹配上了、但 UPDATE 没命中」的行
       * 也算成补上了，返回值会撒谎：日志说「补上 3 条」，实际一条都没写。
       * 这种错不会让功能失效，只会把排查的人带到错的方向 ——
       * 属于最难发现的一类。`changes` 就是 affectedRows。
       */
      const result = await tx
        .prepare(
          `
          UPDATE items
          SET latitude = ?, longitude = ?, coordinate_source = 'dictionary'
          WHERE id = ?
          `
        )
        .run(
          resolved.coordinates.latitude,
          resolved.coordinates.longitude,
          item.id
        );
      filled += result.changes;
    }

    return {
      filled,
      remaining: missing.length - filled,
      unmatchedLocations: [...unmatched].slice(0, MAX_LOGGED_UNMATCHED)
    };
  });
}

/**
 * 打开数据库并确保 schema 存在。
 *
 * 云托管 MySQL 是 Serverless 的：闲置 10 分钟后自动暂停，
 * 下一个请求会触发恢复，**恢复期间首个连接可能报
 * 「CynosDB serverless instance is resuming」**。这不是代码问题，
 * 但会让服务在冷启动时看起来挂了，因此这里做一次重试。
 */
export async function openDatabase(config: DatabaseConfig): Promise<AppDatabase> {
  const pool = mysql.createPool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    // 空字符串表示「不指定默认库」：建库这类操作用得上
    // （业务账号通常没有 `mysql` 系统库的权限，不能拿它当中转）。
    database: config.database || undefined,
    waitForConnections: true,
    connectionLimit: 10,
    // 云托管 MySQL 是 Serverless 的，闲置会自动暂停，恢复首个连接会失败。
    // connectTimeout 给足时间，配合下面的连接错误提示，避免误判成代码问题。
    connectTimeout: 10_000,
    // COUNT(*) 默认返回字符串（避免大整数精度丢失）。这里的计数都不会超过
    // 安全整数范围，返回 number 更符合原 SQLite 代码的预期。
    supportBigNumbers: true,
    bigNumberStrings: false,
    // 时间统一按 UTC 存储（与原先 ISO 8601 字符串一致），避免容器时区影响。
    timezone: "Z",
    charset: "utf8mb4_general_ci",
    // schema 是一个多语句脚本（5 个 CREATE TABLE + 索引），
    // 必须显式开启多语句，否则 mysql2 会把它当成**单条**语句发送，
    // 服务端在第二条 CREATE TABLE 处报 1064 语法错误——
    // 报错位置看起来像「第二条建表语句写错了」，实际原因在这里。
    multipleStatements: true
  });

  const database = wrap(pool);
  await execSchemaWithRetry(database);
  // 建表之后还要补：已存在的库既不会被 CREATE TABLE IF NOT EXISTS 改动列，
  // 也不会长出 SCHEMA 里新加的表。
  await applyTableMigrations(database);
  await applyColumnMigrations(database);
  await applyColumnTypeMigrations(database);
  await applyIndexMigrations(database);
  return database;
}

/**
 * 云托管 MySQL 是 Serverless 的：闲置一段时间会自动暂停，恢复期间**首个**
 * 连接会被拒绝，报 `CynosDB serverless instance is resuming, please try
 * connecting again.`。它只影响第一个连接，稍后重试即可成功。
 *
 * 这个错误出现在建表这一步（`exec` 是第一个真正访问数据库的操作），
 * 所以在这里重试。不重试的话，容器启动会直接失败、服务起不来，
 * 而错误信息看起来像是数据库连不上，很容易被当成配置写错。
 */
const SERVERLESS_RESUMING_HINTS = [
  "is resuming",
  "resuming, please try connecting again"
];

function isServerlessResuming(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return SERVERLESS_RESUMING_HINTS.some((hint) => message.includes(hint));
}

async function execSchemaWithRetry(database: AppDatabase): Promise<void> {
  const maxAttempts = 5;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await database.exec(SCHEMA);
      return;
    } catch (error) {
      if (attempt >= maxAttempts || !isServerlessResuming(error)) {
        throw error;
      }
      // 线性退避：数据库恢复通常在几秒内完成。
      await new Promise((resolve) => setTimeout(resolve, 1_000 * attempt));
    }
  }
}

/**
 * 增量列迁移。
 *
 * ## 为什么必须有这个函数
 *
 * `CREATE TABLE IF NOT EXISTS` 的语义是「表不存在就建，存在就**什么都不做**」
 * —— 它完全不会检查、更不会补齐列。所以往 `SCHEMA` 里新增一个列，
 * 对**新建的数据库**生效，对**已经部署过的数据库**毫无效果，
 * 后者会在第一条引用新列的查询上报 `Unknown column`。
 *
 * 云托管上的数据库正是「已经存在」的那一类，因此这个函数不是可选项。
 *
 * ## 为什么用 information_schema 而不是 `ADD COLUMN IF NOT EXISTS`
 *
 * 后者只有 MariaDB 支持，MySQL 5.7 / 8.0 都不支持该写法。
 * 这里先查 `information_schema.COLUMNS` 再决定要不要 `ALTER`，
 * 在两边都能跑，而且判断依据显式可读。
 *
 * 注意 `DATABASE()` 取自当前连接，所以不需要硬编码库名
 * （云托管上库名可能是 `lost_and_found`，也可能由环境变量指定）。
 */
interface ColumnMigration {
  table: string;
  column: string;
  /** 完整的列定义，直接拼进 ALTER 语句。 */
  definition: string;
}

const COLUMN_MIGRATIONS: ColumnMigration[] = [
  {
    table: "items",
    column: "latitude",
    definition: "DOUBLE NULL COMMENT 'gcj02 纬度，可空'"
  },
  {
    table: "items",
    column: "longitude",
    definition: "DOUBLE NULL COMMENT 'gcj02 经度，可空'"
  },
  {
    /*
     * 坐标来源。
     *
     * 为什么必须落库而不是每次现算：坐标一旦写进去，
     * 「它是用户在地图上亲手点的，还是根据地名从字典里估的」
     * 这个信息就**再也推导不出来**了 —— 两者都只是一对数。
     *
     * 而它决定界面敢说多肯定的话：用户选的点可以说「就在这里」，
     * 字典估算的误差可达百米，只能说「大致在这一带」。
     * 不存这一列，详情页就只能对两种情况说同一句话，其中必有一句是错的。
     *
     * 取值为 'user' / 'dictionary'；老数据为 NULL，
     * 表示来源不明 —— 界面必须按「不敢断言」来措辞。
     */
    table: "items",
    column: "coordinate_source",
    definition:
      "VARCHAR(16) NULL COMMENT 'user=用户选点 dictionary=地名估算 NULL=不明'"
  },
  {
    // NFC 招领帖子关联的个人物品。普通帖子为 NULL；解绑物品时也恢复为 NULL。
    table: "items",
    column: "nfc_asset_id",
    definition: "VARCHAR(64) NULL COMMENT 'NFC 个人物品 ID，可空'"
  }
];

export async function applyColumnMigrations(
  database: AppDatabase,
  migrations: ColumnMigration[] = COLUMN_MIGRATIONS
): Promise<void> {
  for (const migration of migrations) {
    const existing = await database
      .prepare(
        `SELECT COLUMN_NAME AS columnName
           FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE()
            AND TABLE_NAME = ?
            AND COLUMN_NAME = ?`
      )
      .get(migration.table, migration.column);

    if (existing) continue;

    // 表名与列名都是代码里的常量（不是用户输入），因此可以安全拼接。
    await database.exec(
      `ALTER TABLE \`${migration.table}\` ADD COLUMN \`${migration.column}\` ${migration.definition}`
    );
  }
}

/**
 * 把用户可自由填写的长文本列扩到 TEXT。
 *
 * 发布页不再限制物品名称 / 地点 / 联系方式的字数；这些值以前落在
 * VARCHAR(255) 里。只改校验、不改列类型的话，超过 255 字仍会在写入时
 * 直接失败——限制只是从「接口拦截」换成了「数据库报错」，而且报错更难懂。
 *
 * 与 `applyColumnMigrations` 分开的原因是：那边只处理「列不存在」，
 * 这边处理「列存在但类型不对」。两者都必须对**已经上线的库**生效，
 * 所以都用 information_schema 先判断再决定是否 ALTER。
 */
interface ColumnTypeMigration {
  table: string;
  column: string;
  /** 目标 DATA_TYPE（用 information_schema.COLUMNS 的原始小写值比较）。 */
  dataType: string;
  /** 完整的目标列定义，直接拼进 MODIFY COLUMN。 */
  definition: string;
}

const COLUMN_TYPE_MIGRATIONS: ColumnTypeMigration[] = [
  {
    table: "items",
    column: "title",
    dataType: "text",
    definition: "TEXT NOT NULL"
  },
  {
    table: "items",
    column: "location",
    dataType: "text",
    definition: "TEXT NOT NULL"
  },
  {
    table: "items",
    column: "contact_owner",
    dataType: "text",
    definition: "TEXT NOT NULL"
  }
];

export async function applyColumnTypeMigrations(
  database: AppDatabase,
  migrations: ColumnTypeMigration[] = COLUMN_TYPE_MIGRATIONS
): Promise<void> {
  for (const migration of migrations) {
    const existing = (await database
      .prepare(
        `SELECT DATA_TYPE AS dataType
           FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE()
            AND TABLE_NAME = ?
            AND COLUMN_NAME = ?`
      )
      .get(migration.table, migration.column)) as
      | { dataType?: string }
      | undefined;

    // 表/列不存在时跳过：建表逻辑会负责把它建出来，这里不越权。
    if (!existing) continue;
    if (String(existing.dataType ?? "").toLowerCase() === migration.dataType) {
      continue;
    }

    await database.exec(
      `ALTER TABLE \`${migration.table}\` MODIFY COLUMN \`${migration.column}\` ${migration.definition}`
    );
  }
}

/**
 * 老库补 NFC 防重复索引。新库的 SCHEMA 已包含它，这里只做幂等检查。
 * MySQL 的唯一索引允许多个 NULL，因此普通（非 NFC）帖子不受影响。
 */
export async function applyIndexMigrations(database: AppDatabase): Promise<void> {
  const existing = await database
    .prepare(
      `SELECT INDEX_NAME AS indexName
         FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'items'
          AND INDEX_NAME = 'uq_items_nfc_finder'`
    )
    .get();
  if (!existing) {
    await database.exec(
      "ALTER TABLE items ADD UNIQUE KEY uq_items_nfc_finder (nfc_asset_id, owner_user_id)"
    );
  }
}

/**
 * 数据库 schema。
 *
 * 相对原来的 SQLite 版本有三处必要调整：
 *   1. 去掉 `PRAGMA`（MySQL 无对应语句）；
 *   2. `INTEGER PRIMARY KEY AUTOINCREMENT` → `BIGINT AUTO_INCREMENT`，
 *      并显式加 `UNIQUE KEY` 让它能作为自增列；
 *   3. 索引里的 `DESC` 在 MySQL 8.0 之前会被忽略（不报错），
 *      保留写法以便 8.0 生效；5.7 上顺序由优化器决定，语义不受影响。
 *
 * `IF NOT EXISTS` 在两边都支持，因此可重复执行。
 */
/**
 * 校园地点字典表（管理员可在后台编辑）。
 *
 * ## 为什么必须落库，而不是继续放在代码里
 *
 * 原先字典是 `landmarks.ts` 里的一份常量数组（66 个地点）。
 * 它有两个过不去的坎：
 *
 *   1. **改一次就要发一次版**。线上发现某个地点坐标偏了、或者漏了一个楼，
 *      只能改源码 → 重新打包 → 上传云托管。管理员手里没有任何手段；
 *   2. **运营数据不该只有程序员能动**。校园地点是随时在变的
 *      （新楼启用、旧楼改名、食堂换招牌），它本质上是**数据**，不是代码。
 *
 * 落库之后，管理员在管理后台改的东西落在这张表里、活过重新部署。
 *
 * ## 代码里的常量降级为「默认种子」
 *
 * 播种是**幂等**的：按 id 把代码字典里缺的条目补进来，已存在的一律不动。
 * 于是两边都不丢：
 *
 *   - 管理员改过的值永远优先（播种不覆盖已存在的行）；
 *   - 代码里新增的默认地点会自动补进来（新库里就有全套 66 个起手）；
 *   - 管理员**删掉**的默认地点不会在下次部署又冒出来
 *     （播种只 insert，从不 delete）。
 *
 * 反过来的代价：在代码里**删掉**一个默认地点，线上库不会跟着删。
 * 这是刻意选的——线上数据比代码常量重要，代码不该能远程抹掉运营数据。
 * 要删就在管理后台删。
 */
const LANDMARKS_TABLE = `
  CREATE TABLE IF NOT EXISTS landmarks (
    id VARCHAR(64) NOT NULL,
    name VARCHAR(128) NOT NULL,
    -- 别名列表，存 JSON 数组文本（如 ["东操","东操场"]）。
    -- 用 JSON 而不是另开一张表：别名只会整体读写，从不单独查询，
    -- 拆表只会多一次 join 和一套无谓的写时一致性负担。
    aliases TEXT NOT NULL,
    -- gcj02，与微信 <map> / wx.chooseLocation 同坐标系，无需转换。
    latitude DOUBLE NOT NULL,
    longitude DOUBLE NOT NULL,
    zone VARCHAR(64) NOT NULL,
    -- seed=代码默认值播种进来的；admin=管理员在后台新增或改过的。
    -- 留着是为了排查「这个地点到底是谁定的」，也让「默认值」可被识别。
    source VARCHAR(16) NOT NULL DEFAULT 'seed',
    -- 软删除墓碑：非 NULL 表示管理员删掉了它。
    --
    -- ## 为什么必须留一行墓碑，而不是直接 DELETE
    --
    -- 播种是按 id 判断「这个默认地点在不在表里」的。删掉一行之后，那次
    -- 判断就会认为它「缺」，于是下次部署把它插回来 —— 管理员删掉的地点
    -- 过几天自己复活了，而且**只在重新部署后**才出现，最难查的一类。
    -- （这个坑真实踩过：第一版就是直接 DELETE，探针里删完再播种，
    -- ximen 立刻回来了。）
    --
    -- 留一行带删除标记的墓碑，既让播种知道「这条被有意删掉了、别再补」，
    -- 也让「改名」和「删除」两种情况都不会互相误伤。
    deleted_at VARCHAR(32) NULL,
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL,
    PRIMARY KEY (id),
    KEY idx_landmarks_name (name),
    CONSTRAINT chk_landmarks_source CHECK (source IN ('seed', 'admin'))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
`;

/**
 * `deleted_at` 的增量列迁移。
 *
 * 见 `COLUMN_MIGRATIONS` 的说明：`CREATE TABLE IF NOT EXISTS` 不会给
 * 已存在的表补列。而 `landmarks` 表在**本地和线上都已经建出来了**
 * （上一个提交里就加了这张表），所以这个新列必须靠 ALTER 补上，
 * 否则线上第一条查询就报 `Unknown column 'deleted_at'`。
 *
 * 复用 `COLUMN_MIGRATIONS` 的同一套机制，不另写一遍。
 */
const LANDMARKS_COLUMN_MIGRATIONS: ColumnMigration[] = [
  {
    table: "landmarks",
    column: "deleted_at",
    definition:
      // 只写列定义，**不要**带 `ADD COLUMN` —— `applyColumnMigrations` 会自己加。
      // 多写一遍会拼成 `ADD COLUMN ADD COLUMN ...`，报 "Unknown data type: 'ADD'"；
      // 那个报错看起来像列类型写错了，实际是前缀重复。
      "VARCHAR(32) NULL COMMENT '软删除墓碑，非 NULL 表示已删除'"
  }
];

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS items (
    id VARCHAR(64) NOT NULL,
    owner_user_id VARCHAR(128) NOT NULL,
    type VARCHAR(16) NOT NULL,
    -- 名称 / 地点 / 联系方式不设应用层字数上限，因此用 TEXT；
    -- 已有库由 COLUMN_TYPE_MIGRATIONS 扩列（CREATE TABLE IF NOT EXISTS 不会改列类型）。
    title TEXT NOT NULL,
    category VARCHAR(64) NOT NULL,
    location TEXT NOT NULL,
    -- 可选坐标（gcj02，与微信 <map> / wx.chooseLocation 同坐标系，无需转换）。
    --
    -- 允许 NULL 是设计的一部分，不是遗漏：用户可能不给坐标（只填地名文本），
    -- 或地名不在校园字典里。所有空间逻辑都必须能降级到纯文字匹配，
    -- 见 geo.ts 与 landmarks.ts 的说明。
    --
    -- 用 DOUBLE 而不是 DECIMAL：校园尺度上 DOUBLE 的精度
    -- （约 1e-14 度，远小于 1 毫米）完全够用，写入也更便宜。
    latitude DOUBLE NULL,
    longitude DOUBLE NULL,
    -- 坐标来源：见 COLUMN_MIGRATIONS 里同名列的说明。
    -- 老数据为 NULL = 来源不明，界面据此改用不敢断言的措辞。
    coordinate_source VARCHAR(16) NULL,
    -- NFC 碰一碰发布的招领帖子关联到个人物品；普通帖子与解绑后的帖子为 NULL。
    nfc_asset_id VARCHAR(64) NULL,
    occurred_at VARCHAR(32) NOT NULL,
    description TEXT NOT NULL,
    contact_owner TEXT NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'open',
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL,
    closed_at VARCHAR(32) NULL,
    PRIMARY KEY (id),
    KEY idx_items_status_created (status, created_at),
    KEY idx_items_type_category (type, category),
    -- 同一拾获者对同一 NFC 物品只能发布一条；普通帖子的 NULL 不冲突。
    UNIQUE KEY uq_items_nfc_finder (nfc_asset_id, owner_user_id),
    CONSTRAINT chk_items_type CHECK (type IN ('lost', 'found')),
    CONSTRAINT chk_items_status CHECK (status IN ('open', 'contacted', 'closed'))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

  CREATE TABLE IF NOT EXISTS item_images (
    id BIGINT NOT NULL AUTO_INCREMENT,
    item_id VARCHAR(64) NOT NULL,
    url VARCHAR(512) NOT NULL,
    sort_position INT NOT NULL DEFAULT 0,
    PRIMARY KEY (id),
    KEY idx_item_images_item (item_id, sort_position),
    CONSTRAINT fk_item_images_item FOREIGN KEY (item_id)
      REFERENCES items(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

  CREATE TABLE IF NOT EXISTS claims (
    id VARCHAR(64) NOT NULL,
    item_id VARCHAR(64) NOT NULL,
    applicant_user_id VARCHAR(128) NOT NULL,
    claim_description TEXT NOT NULL,
    applicant_contact VARCHAR(255) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_claims_item_applicant (item_id, applicant_user_id),
    KEY idx_claims_item (item_id, created_at),
    CONSTRAINT fk_claims_item FOREIGN KEY (item_id)
      REFERENCES items(id) ON DELETE CASCADE,
    CONSTRAINT chk_claims_status CHECK (status IN ('pending', 'contacted'))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

  CREATE TABLE IF NOT EXISTS nfc_assets (
    id VARCHAR(64) NOT NULL,
    owner_user_id VARCHAR(128) NOT NULL,
    -- 随机 bearer 凭证只用于解析公开物品资料，不在列表接口中下发。
    tag_token VARCHAR(64) NOT NULL,
    -- 微信 generateNFCScheme 返回值；未配置微信能力时先为 NULL。
    launch_scheme TEXT NULL,
    name VARCHAR(80) NOT NULL,
    category VARCHAR(64) NOT NULL,
    description TEXT NOT NULL,
    image_url VARCHAR(512) NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    -- pending 表示只有资料/Scheme，只有手机写卡成功后才能变成 written。
    write_state VARCHAR(16) NOT NULL DEFAULT 'pending',
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL,
    last_written_at VARCHAR(32) NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_nfc_assets_token (tag_token),
    KEY idx_nfc_assets_owner (owner_user_id, created_at),
    CONSTRAINT chk_nfc_assets_status CHECK (status IN ('active', 'lost', 'found', 'returned')),
    CONSTRAINT chk_nfc_assets_write_state CHECK (write_state IN ('pending', 'written'))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

  CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(64) NOT NULL,
    openid VARCHAR(191) NOT NULL,
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_users_openid (openid)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

  CREATE TABLE IF NOT EXISTS sessions (
    token VARCHAR(128) NOT NULL,
    user_id VARCHAR(64) NOT NULL,
    created_at VARCHAR(32) NOT NULL,
    expires_at VARCHAR(32) NOT NULL,
    last_seen_at VARCHAR(32) NOT NULL,
    PRIMARY KEY (token),
    KEY idx_sessions_user (user_id),
    KEY idx_sessions_expires (expires_at),
    CONSTRAINT fk_sessions_user FOREIGN KEY (user_id)
      REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
`;

/**
 * 表级增量迁移。
 *
 * 与 `COLUMN_MIGRATIONS` 是同一个坑的两半：`CREATE TABLE IF NOT EXISTS`
 * 对**已存在的库**什么都不做，所以往 `SCHEMA` 里新增一张表，
 * 只对新建的库生效 —— 线上那个已经跑起来的库永远不会有这张表，
 * 之后第一条引用它的查询报 `Table 'landmarks' doesn't exist`。
 *
 * 这里复用 `LANDMARKS_TABLE` 而不是把建表语句抄一遍：抄一份就意味着
 * 以后改列只改到一处，两边悄悄分叉，而症状是「新库正常、老库报错」
 * 这种极难复现的差异。
 */
const TABLE_MIGRATIONS: string[] = [LANDMARKS_TABLE];

export async function applyTableMigrations(
  database: AppDatabase
): Promise<void> {
  for (const statement of TABLE_MIGRATIONS) {
    await database.exec(statement);
  }
  /*
   * 建完表还要补列。`TABLE_MIGRATIONS` 里那句是
   * `CREATE TABLE IF NOT EXISTS` —— 对**已经建好**的 landmarks 表
   * （上一个提交就加上了）它什么都不做，所以后来新增的 `deleted_at`
   * 必须靠 ALTER 补，否则线上第一条查询就报 Unknown column。
   */
  await applyColumnMigrations(database, LANDMARKS_COLUMN_MIGRATIONS);
}
