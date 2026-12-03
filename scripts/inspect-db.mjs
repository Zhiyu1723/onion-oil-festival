/**
 * 快速查看数据库现状，用于本地排错和云托管上线后的自检。
 *
 * 用法（本地默认连 .devtools 里的 MariaDB）：
 *
 *   node scripts/inspect-db.mjs
 *
 * 云托管上排错时，把控制台里的数据库信息填进环境变量再跑：
 *
 *   MYSQL_ADDRESS=<内网地址> MYSQL_USERNAME=<用户> MYSQL_PASSWORD=<密码> \
 *     node scripts/inspect-db.mjs
 *
 * ## 为什么单独写一个脚本而不是用 mysql 客户端
 *
 * 云托管的 MySQL 只允许**同环境内网**访问，本机的 mysql 客户端连不上；
 * 这个脚本可以在「云端调试 → webshell」里直接跑，把结果贴出来。
 */
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 与 apps/api/src/index.ts 相同的 .env 查找顺序，方便本地直接跑。
for (const candidate of [
  path.join(repoRoot, ".env"),
  path.join(repoRoot, "apps", "api", ".env")
]) {
  if (existsSync(candidate)) {
    process.loadEnvFile(candidate);
    break;
  }
}

/** 把 `host:port`（云托管的形式）拆成主机与端口。 */
function parseAddress(rawAddress) {
  const address = String(rawAddress ?? "").trim();
  if (!address) {
    throw new Error(
      "缺少 MYSQL_ADDRESS 环境变量。本地开发先运行 `npm run db:start`，" +
        "或在 .env 里配置 MYSQL_ADDRESS / MYSQL_USERNAME / MYSQL_PASSWORD。"
    );
  }
  const withoutScheme = address.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  const hostAndPort = withoutScheme.split("/")[0] ?? "";
  const separator = hostAndPort.lastIndexOf(":");
  const host = (
    separator === -1 ? hostAndPort : hostAndPort.slice(0, separator)
  ).trim();
  const portText = separator === -1 ? "" : hostAndPort.slice(separator + 1).trim();
  return { host, port: portText ? Number.parseInt(portText, 10) : 3306 };
}

const { host, port } = parseAddress(process.env.MYSQL_ADDRESS);
const database = process.env.MYSQL_DATABASE?.trim() || "lost_and_found";

let connection;
try {
  connection = await mysql.createConnection({
    host,
    port,
    user: process.env.MYSQL_USERNAME?.trim() ?? "",
    password: process.env.MYSQL_PASSWORD ?? "",
    database,
    timezone: "Z"
  });
} catch (error) {
  // 云托管 MySQL 是 Serverless 的，闲置后会暂停，恢复期首个连接会失败。
  // 这不是配置错误，说清楚可以省掉一轮排查。
  const message = error instanceof Error ? error.message : String(error);
  console.error(`连接数据库失败：${message}`);
  if (message.includes("is resuming")) {
    console.error(
      "这是云托管 MySQL 闲置后正在恢复，稍等几秒重试即可，不是配置问题。"
    );
  }
  process.exit(1);
}

console.log(`数据库：${database} @ ${host}:${port}\n`);

const [tables] = await connection.query(
  "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name",
  [database]
);
console.log("tables:", tables.map((row) => row.name).join(", "));

for (const table of ["users", "sessions", "items", "item_images", "claims"]) {
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS count FROM \`${table}\``
  );
  console.log(`${table}:`, rows[0]?.count ?? 0);
}

const [statuses] = await connection.query(
  "SELECT status, COUNT(*) AS count FROM items GROUP BY status"
);
console.log(
  "item status:",
  statuses.map((row) => `${row.status}=${row.count}`).join(" ") || "（无数据）"
);

const [sessionSample] = await connection.query(
  "SELECT expires_at, last_seen_at FROM sessions LIMIT 1"
);
console.log("session sample:", JSON.stringify(sessionSample[0] ?? null));

await connection.end();
