import mysql from "mysql2/promise";
import { openDatabase, type AppDatabase } from "../../src/db.js";

/**
 * 测试用的 MySQL 库。
 *
 * 原先测试用 `node:sqlite` 的 `:memory:`，每个测试文件天然互不干扰。
 * 迁移到 MySQL 后必须连**真实服务**，因此隔离方式改成：
 * **每个测试文件一个独立库名**。Node 的测试运行器会并行跑多个文件，
 * 库名不同才不会互相清表。
 *
 * ## 配置
 *
 * 读 `TEST_MYSQL_*` 环境变量，缺省指向本机开发用的 MariaDB
 * （见 `npm run db:start`）：
 *
 *   TEST_MYSQL_ADDRESS=127.0.0.1:3307
 *   TEST_MYSQL_USERNAME=app
 *   TEST_MYSQL_PASSWORD=apppw
 *
 * 云托管 MySQL 是内网地址，本机连不上，所以测试请用本机库。
 */

interface TestDatabaseOptions {
  /** 库名后缀。同一文件内多次调用请传不同值。 */
  label: string;
}

export interface TestDatabase {
  database: AppDatabase;
  /** 库名，便于排查问题。 */
  name: string;
  /** 关闭连接池。未关闭时 Node 进程不会退出，测试会挂住。 */
  close(): Promise<void>;
}

/** 库名只允许小写字母、数字、下划线，且不能以数字开头。 */
function sanitize(part: string): string {
  const cleaned = part.toLowerCase().replace(/[^a-z0-9_]/g, "_");
  return /^[a-z_]/.test(cleaned) ? cleaned : `t_${cleaned}`;
}

function splitAddress(address: string): { host: string; port: number } {
  const index = address.lastIndexOf(":");
  const host = index === -1 ? address : address.slice(0, index);
  const portText = index === -1 ? "" : address.slice(index + 1);
  return {
    host: host || "127.0.0.1",
    port: portText ? Number.parseInt(portText, 10) : 3306
  };
}

function readConfig() {
  const address = process.env.TEST_MYSQL_ADDRESS?.trim() || "127.0.0.1:3307";
  return {
    ...splitAddress(address),
    user: process.env.TEST_MYSQL_USERNAME?.trim() || "app",
    password: process.env.TEST_MYSQL_PASSWORD ?? "apppw"
  };
}

/**
 * 建一个空库。
 *
 * 这里刻意用 mysql2 原生连接，而不是 `openDatabase()`：
 * 后者会立刻执行 schema，而建库阶段还没有可用的默认库，
 * 会直接报 "No database selected"。
 *
 * 库名是代码生成的白名单字符（见 `sanitize`），用户名与密码走参数化查询；
 * DDL 的标识符本来就无法用 `?` 占位，因此这里用反引号包裹。
 */
async function createDatabase(
  config: ReturnType<typeof readConfig>,
  name: string
): Promise<void> {
  const connection = await mysql.createConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    multipleStatements: true
  });
  try {
    await connection.query(
      `CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci`
    );
  } finally {
    await connection.end();
  }
}

/**
 * 打开一个干净的测试库。
 *
 * 库名带唯一后缀并**每次新建**：这样不必依赖 `DROP TABLE` 的权限，
 * 也彻底避免并行测试文件之间的干扰。
 */
export async function createTestDatabase(
  options: TestDatabaseOptions
): Promise<TestDatabase> {
  const config = readConfig();
  // 时间戳 + 随机后缀，保证并行/重复运行不撞名。
  const suffix = `${Date.now().toString(36)}${Math.random()
    .toString(36)
    .slice(2, 7)}`;
  const name = `lf_test_${sanitize(options.label)}_${suffix}`.slice(0, 64);

  await createDatabase(config, name);

  // 连到新库；openDatabase 会在这里建好 schema。
  const database = await openDatabase({ ...config, database: name });

  return {
    database,
    name,
    async close() {
      await database.close();
    }
  };
}

/**
 * 测试库不可用时给出可操作的提示。
 *
 * 这类失败如果不写清楚，排查方向会跑到代码上，
 * 而实际原因往往只是「本机 MySQL 没启动」。
 */
export function describeTestDatabaseRequirement(): string {
  const address = process.env.TEST_MYSQL_ADDRESS?.trim() || "127.0.0.1:3307";
  return [
    `测试需要一个可用的 MySQL/MariaDB（当前配置 ${address}）。`,
    "本机开发：先执行 `npm run db:start` 启动，再跑 `npm test`。",
    "或设置 TEST_MYSQL_ADDRESS / TEST_MYSQL_USERNAME / TEST_MYSQL_PASSWORD 指向其他实例。"
  ].join("\n");
}
