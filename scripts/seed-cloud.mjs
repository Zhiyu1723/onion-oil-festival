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
console.log("本机连不上（实测连接超时）。所以必须在容器里、用容器已拿到的 MYSQL_*");
console.log("环境变量去连库——控制台的「云端调试 → webshell」就是为此提供的入口。\n");

console.log("步骤（用「云端调试 → webshell」，在跑着的容器里执行）：");
console.log("  1. 先确保镜像里有 dist/seed.js");
console.log("     控制台 → 服务管理 → guixun-api → 部署发布 → 上传 npm run pack:cloudrun");
console.log("     生成的最新包（seed.ts 会被编译进 dist/）。老镜像没有这个文件。");
console.log("");
console.log("  2. 服务管理 → guixun-api → 云端调试 → 打开 webshell，进入工作目录：");
console.log("       cd /repo/apps/api");
console.log("");
console.log("  3. 执行：");
console.log("       node dist/seed.js");
console.log("");
console.log("  4. 看输出，出现下面这行就成功了：");
console.log("       已灌入演示数据：0 → 5 条。");
console.log("     若显示「条目数未变化」，说明表里已有数据——这是幂等保护，不是失败。");
console.log("");
console.log("注意：镜像里**只有 dist/ 与 package.json**（Dockerfile 的 runtime 阶段");
console.log("只 COPY dist）。所以能执行的只有编译产物；仓库根的 scripts/*.mjs 不在");
console.log("镜像里，在容器里跑 `node scripts/xxx.mjs` 一定报找不到文件。");
console.log("");
console.log("不要用「改启动命令」的方式灌数据：那样服务在灌数据期间不提供 HTTP，");
console.log("而且容易忘了改回来。webshell 不打断服务。");
console.log("");

if (envId) {
  console.log(`当前小程序处在云托管模式，环境 ID：${envId}`);
}
console.log("灌完数据后，首页应当能看到 5 条失物/招领，其中包含一对");
console.log("「深绿色卡包」的 lost/found 样本，便于演示匹配效果。");

process.exit(0);
