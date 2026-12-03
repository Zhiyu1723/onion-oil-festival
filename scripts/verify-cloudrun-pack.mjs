#!/usr/bin/env node
/**
 * 校验云托管代码包是否合规。
 *
 * 为什么需要：云托管构建失败时只给一句「任务失败」，分不清是包的问题还是
 * Dockerfile 的问题。这个脚本先把「包本身」排除掉——它只读 zip，不用 Docker。
 *
 * 检查项：
 *   1. 条目名是否用 `/` 分隔（zip 规范要求；`\` 会让 Linux 解压报噪声告警）
 *   2. 顶层是否只有 Dockerfile / .dockerignore / package.json / package-lock.json / apps
 *   3. 是否混入了 .env、node_modules、小程序代码等不该上传的内容
 *
 * 用法：node scripts/verify-cloudrun-pack.mjs <zip路径>
 */

import { statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import process from "node:process";

const zipPath = process.argv[2];
if (!zipPath) {
  console.error("用法：node scripts/verify-cloudrun-pack.mjs <zip路径>");
  process.exit(1);
}

// 用 .NET 读 zip：自己解析二进制容易写错偏移量（第一版就踩了），
// 而 .NET 的实现是可靠的，还能如实反映其他工具看到的分隔符。
const script = `
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead(${`'${zipPath.replace(/'/g, "''")}'`})
try {
  $zip.Entries | ForEach-Object { $_.FullName }
} finally { $zip.Dispose() }
`;

const entries = execFileSync("powershell", ["-NoProfile", "-Command", script], {
  encoding: "utf8"
})
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean);

console.log(`检查：${zipPath}`);
console.log(`大小：${(statSync(zipPath).size / 1024).toFixed(1)} KB`);
console.log(`条目数：${entries.length}\n`);

const problems = [];

const backslash = entries.filter((name) => name.includes("\\"));
if (backslash.length > 0) {
  problems.push(
    `${backslash.length} 个条目用反斜杠分隔（例：${backslash[0]}）。` +
      "Linux 解压会报「appears to use backslashes as path separators」，应改用 /。"
  );
}

const EXPECTED_TOP = new Set([
  "Dockerfile",
  ".dockerignore",
  "package.json",
  "package-lock.json",
  "apps"
]);
const topLevels = [...new Set(entries.map((name) => name.replace(/\\/g, "/").split("/")[0]))];
for (const top of topLevels) {
  if (!EXPECTED_TOP.has(top)) {
    problems.push(`预期外的顶层条目：${top}`);
  }
}

for (const required of ["Dockerfile", ".dockerignore", "package.json", "package-lock.json"]) {
  if (!entries.includes(required)) {
    problems.push(`缺少必需的顶层文件：${required}`);
  }
}
if (!entries.some((name) => name.replace(/\\/g, "/").startsWith("apps/api/src/"))) {
  problems.push("缺少 apps/api/src/ 下的源码");
}

for (const pattern of [".env", "node_modules", ".devtools", "apps/miniapp", "apps/web", "uploads"]) {
  const hits = entries.filter((name) => name.replace(/\\/g, "/").includes(pattern));
  if (hits.length > 0) {
    problems.push(`不应包含「${pattern}」，但发现 ${hits.length} 个条目：${hits[0]}`);
  }
}

// 非 ASCII 文件名会让云托管的解压步骤失败。
//
// 实测来源：云托管构建流水线用 `set -eo pipefail` 跑 unzip，遇到非 UTF-8
// 编码的条目名时 unzip 返回非 0，脚本**立即中断**——日志里只看到 inflating
// 行、没有 "ZIP package extracted."，报错是笼统的「任务失败」/check_build_image
// fail，完全看不出是文件名的问题。中文文件名是最常见的触发源。
//
// 因此这里主动拦截，而不是等构建机上炸。
const nonAscii = entries.filter((name) => /[^\x20-\x7e]/.test(name));
if (nonAscii.length > 0) {
  problems.push(
    `${nonAscii.length} 个条目名含非 ASCII 字符（例：${nonAscii[0]}）。` +
      "云托管解压脚本会因此失败，请把文件名改成纯 ASCII。"
  );
}

console.log("条目列表：");
for (const name of entries) {
  console.log(`  ${name}`);
}

console.log("");
if (problems.length === 0) {
  console.log("✓ 包结构合规");
  process.exit(0);
}
console.log("发现问题：");
for (const problem of problems) {
  console.log(`  ✗ ${problem}`);
}
process.exit(1);
