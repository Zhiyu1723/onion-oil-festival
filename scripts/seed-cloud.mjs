#!/usr/bin/env node
/**
 * 打印「往线上库灌演示数据」的操作步骤。
 *
 * ## 为什么只是一个提示脚本
 *
 * 云托管 MySQL 是**内网地址**，只在环境的 VPC 内可达。开发者本机连不上
 * （实测连接超时），云托管控制台也没有「在容器里执行一条命令」的入口，
 * 所以这件事**只能由人在控制台操作**。假装能自动化会更糟：会让人以为
 * 本机跑一下就行，结果连的是本机数据库。
 *
 * 真正执行灌数据的是镜像里的 `apps/api/src/seed.ts`（编译为 `dist/seed.js`），
 * 它用容器已经拿到的 `MYSQL_*` 环境变量去连库。这个脚本只负责把步骤讲清楚，
 * 并把保持不变的值替你填好。
 */

import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 读一下当前配置，只为了确认处在云托管模式（不打印任何密钥）。 */
function readLocalCloudEnvId() {
  const configPath = path.join(repoRoot, "apps", "miniapp", "miniprogram", "config.local.ts");
  if (!existsSync(configPath)) {
    return null;
  }
  const match = /cloudEnvId\s*=\s*"([^"]*)"/.exec(readFileSync(configPath, "utf8"));
  return match?.[1]?.trim() || null;
}

const envId = readLocalCloudEnvId();

console.log("往线上数据库灌演示数据\n");
console.log("为什么不能在本机做：云托管 MySQL 是内网地址，只在该环境的 VPC 内可达，");
console.log("本机连不上；控制台也没有「在容器里执行命令」的入口。所以要在容器里跑。\n");

console.log("前提：镜像里包含 dist/seed.js");
console.log("  → 用 `npm run pack:cloudrun` 打的包已包含（apps/api/src/seed.ts 会被编译进去）。");
console.log("  → 老的镜像没有这个文件，需要先重新部署一次。\n");

console.log("步骤：");
console.log("  1. 控制台 → 服务管理 → guixun-api → 部署发布 → 上传代码包");
console.log("     （用 npm run pack:cloudrun 生成的最新包，重新部署一次，让镜像里有 seed.js）");
console.log("");
console.log("  2. 服务管理 → guixun-api → 服务设置 → 找到「启动命令」");
console.log("     临时改成：node dist/seed.js");
console.log("     保存后会触发一次重启，这次启动只做灌数据，不启动 HTTP 服务。");
console.log("");
console.log("  3. 看日志，出现下面这行就成功了：");
console.log("       已灌入演示数据：0 → 5 条。");
console.log("     若显示「条目数未变化」，说明表里已有数据——这是幂等保护，不是失败。");
console.log("");
console.log("  4. **把启动命令改回去**（留空即用镜像默认的 node dist/index.js），");
console.log("     再次保存，让服务恢复正常。步骤 2 之后服务是不提供 HTTP 的。");
console.log("");

if (envId) {
  console.log(`当前小程序处在云托管模式，环境 ID：${envId}`);
}
console.log("灌完数据后，首页应当能看到 5 条失物/招领，其中包含一对");
console.log("「深绿色卡包」的 lost/found 样本，便于演示匹配效果。");

process.exit(0);
