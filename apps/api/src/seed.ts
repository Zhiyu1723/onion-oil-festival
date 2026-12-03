/**
 * 往当前数据库灌一批演示数据。**在容器内运行**。
 *
 * ## 为什么需要单独一个入口
 *
 * 云托管的 MySQL 用的是**内网地址**（形如 `10.39.108.165:3306`），只在环境
 * 的 VPC 内可达。开发者本机连不上它——实测连接超时。所以「灌数据」这件事
 * 没有本机捷径，必须在容器里、用容器已经拿到的那套数据库配置来做。
 *
 * 另一种想法是「让服务在启动时自动灌」，但那样会把演示数据带进正式流程：
 * 门禁开启时 `server.ts` 刻意**不**灌演示数据，否则「清空数据」之后一重启
 * 就被重新灌满。演示数据应当是显式动作，不是启动副作用。
 *
 * ## 幂等
 *
 * `seedDemoData` 只在 `items` 表为空时插入，所以重复运行是安全的：
 * 表里只要有数据就原样返回，不会重复插入、也不会覆盖已有内容。
 *
 * 用法（在容器里）：
 *   node dist/seed.js
 */

import { existsSync } from "node:fs";
import path from "node:path";
import { openDatabase, readDatabaseConfig, seedDemoData } from "./db.js";

// 与 index.ts 一致地加载 .env：本机运行时需要，容器里由平台注入环境变量。
const environmentPaths = [
  path.resolve(process.cwd(), ".env"),
  path.resolve(process.cwd(), "../../.env"),
  path.resolve(import.meta.dirname, "../../../.env")
];
const environmentPath = [...new Set(environmentPaths)].find(existsSync);
if (environmentPath) {
  process.loadEnvFile(environmentPath);
}

const config = readDatabaseConfig(process.env);
// 明确打印连接到哪个库，避免「以为连的是云库、其实连的是本机」。
// 地址可能含内网信息，这里只打印主机与库名，不打印账号密码。
console.log(`目标数据库：${config.host}:${config.port} / ${config.database}`);

const database = await openDatabase(config);
try {
  const before = (await database
    .prepare("SELECT COUNT(*) AS count FROM items")
    .get()) as { count: number } | undefined;

  await seedDemoData(database);

  const after = (await database
    .prepare("SELECT COUNT(*) AS count FROM items")
    .get()) as { count: number } | undefined;

  const beforeCount = Number(before?.count ?? 0);
  const afterCount = Number(after?.count ?? 0);

  if (afterCount === beforeCount) {
    console.log(
      `条目数未变化（${afterCount} 条）：表里已有数据，演示数据不会重复插入。`
    );
  } else {
    console.log(`已灌入演示数据：${beforeCount} → ${afterCount} 条。`);
  }
} finally {
  await database.close();
}
