#!/usr/bin/env node
/**
 * 打出「上传到微信云托管控制台」的代码包。
 *
 * 为什么需要这个脚本，而不是让人手动框选文件：
 *
 * 1. 云托管代码包上传有 **2 MiB** 上限，随手打包整个仓库是 19 MB 级别，
 *    会直接失败；真正需要的只有几十个文件。
 * 2. 打包范围必须和 `.dockerignore` 一致——镜像里用不到的东西传上去纯属
 *    浪费，而且仓库里有 `.env`（数据库密码、管理口令）这类**绝不能上传**
 *    的文件，靠人记是记不住的。
 * 3. 敲错一个目录层级，构建会在容器里以看不懂的方式失败，很难回推原因。
 *
 * 用法：
 *   node scripts/pack-cloudrun.mjs              # 输出到 dist-cloudrun/guixun-api-<时间>.zip
 *   node scripts/pack-cloudrun.mjs --out <路径>  # 指定输出文件
 *   node scripts/pack-cloudrun.mjs --list        # 只列出会打进包的文件，不压缩
 *
 * 打出的 zip 解压后**第一层就是仓库根**（有 Dockerfile、package.json），
 * 因此控制台填：构建目录 `/`、Dockerfile 路径 `Dockerfile`。
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 控制台上限 2 MiB。留一点余量避免刚好卡线。 */
const SIZE_LIMIT = 2 * 1024 * 1024;
const SIZE_WARN = 1.8 * 1024 * 1024;

/**
 * 真正参与容器构建的文件。
 *
 * 刻意**逐项列出**而不是「排除法」：排除法一旦漏掉一条规则，就会把不该传的
 * 东西传上去（比如 `.env`）。白名单错了只是构建失败，黑名单错了是泄密。
 */
const INCLUDE = ["Dockerfile", ".dockerignore", "package.json", "package-lock.json", "apps/api"];

/** 即使在白名单目录里也要剔除的。 */
const EXCLUDE_PATTERNS = [
  /(^|[\\/])node_modules([\\/]|$)/,
  /(^|[\\/])dist([\\/]|$)/,
  /(^|[\\/])\.devtools([\\/]|$)/,
  /(^|[\\/])uploads([\\/]|$)/,
  /(^|[\\/])data([\\/]|$)/,
  /(^|[\\/])\.env$/,
  /(^|[\\/])\.tmp-/,
  /(^|[\\/])test([\\/]|$)/,
  /\.log$/,
  /\.md$/,
  /\.map$/
];

function readFlag(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}
const listOnly = process.argv.includes("--list");

function collect() {
  const files = [];
  for (const entry of INCLUDE) {
    const absolute = path.join(repoRoot, entry);
    if (!existsSync(absolute)) {
      throw new Error(`打包清单里有不存在的路径：${entry}`);
    }
    // 文件直接收，目录交给 git 枚举（能自动尊重 .gitignore）。
    files.push(relative(absolute), ...enumerate(absolute));
  }
  return files.filter((file) => file && !EXCLUDE_PATTERNS.some((re) => re.test(file)));
}

function relative(absolute) {
  if (statSync(absolute).isFile()) {
    return path.relative(repoRoot, absolute).split(path.sep).join("/");
  }
  return null;
}

function enumerate(absolute) {
  if (statSync(absolute).isFile()) {
    return [];
  }
  // 用 git 枚举：它会自动跳过 .gitignore 里的内容（node_modules、dist 等）。
  const out = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", absolute],
    { cwd: repoRoot, encoding: "utf8" }
  );
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split(path.sep).join("/"));
}

function main() {
  const files = [...new Set(collect())].sort();

  if (files.length === 0) {
    throw new Error("没有收集到任何文件，打包清单可能写错了。");
  }

  const detail = files.map((file) => ({
    file,
    bytes: statSync(path.join(repoRoot, file)).size
  }));
  const total = detail.reduce((sum, item) => sum + item.bytes, 0);

  console.log(`参与打包的文件：${files.length} 个，合计 ${(total / 1024).toFixed(1)} KB`);
  console.log("");

  if (listOnly) {
    for (const item of detail) {
      console.log(`  ${(item.bytes / 1024).toFixed(1).padStart(8)} KB  ${item.file}`);
    }
    return;
  }

  if (total > SIZE_LIMIT) {
    console.error(
      `✗ 打包内容 ${(total / 1024 / 1024).toFixed(2)} MiB 超过云托管 2 MiB 上限。\n` +
        "  请检查是否误把 node_modules 或 dist 收了进来。"
    );
    process.exit(1);
  }

  const stamp = new Date()
    .toISOString()
    .replace(/[-:T]/g, "")
    .slice(0, 12);
  const outPath =
    readFlag("--out") ?? path.join(repoRoot, "dist-cloudrun", `guixun-api-${stamp}.zip`);

  mkdirSync(path.dirname(outPath), { recursive: true });
  rmSync(outPath, { force: true });
  rmSync(`${outPath}.tmp`, { recursive: true, force: true });

  // 用 .NET 的 ZipArchive **显式写入条目名**，而不是把文件摊到临时目录再
  // 交给 Compress-Archive。
  //
  // 原因：Compress-Archive 会把 Windows 的 `\` 直接写进 zip 条目名。虽然
  // 大多数解压工具能容忍，但 Linux 下的 unzip 会报
  // 「appears to use backslashes as path separators」，在云托管构建日志里
  // 表现为一堆噪声，且个别工具会因此认不出目录结构。zip 规范要求 `/`。
  //
  // 另外这样也不用 staging 目录，代码更短。
  const psScript = `
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$zipPath = ${psLiteral(outPath)}
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
$zip = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  $entries = @(
${files.map((file) => `    @{ Name = ${psLiteral(file)}; Source = ${psLiteral(path.join(repoRoot, file))} }`).join(",\n")}
  )
  foreach ($entry in $entries) {
    # 条目名恒用 '/' 分隔，符合 zip 规范。
    $name = $entry.Name -replace '\\\\', '/'
    $created = $zip.CreateEntry($name, [System.IO.Compression.CompressionLevel]::Optimal)
    $stream = $created.Open()
    try {
      $bytes = [System.IO.File]::ReadAllBytes($entry.Source)
      $stream.Write($bytes, 0, $bytes.Length)
    } finally { $stream.Dispose() }
  }
} finally { $zip.Dispose() }
`;
  execFileSync("powershell", ["-NoProfile", "-Command", psScript], { stdio: "inherit" });

  const zipped = statSync(outPath).size;
  console.log("");
  console.log(`√ 已生成：${outPath}`);
  console.log(`  压缩后 ${(zipped / 1024).toFixed(1)} KB（上限 2048 KB）`);
  console.log("");
  console.log("控制台里这样填：");
  console.log("  构建目录        /");
  console.log("  Dockerfile 路径 Dockerfile");
  console.log("  监听端口        80");
  console.log("");
  console.log("提醒：包里**不含** .env，数据库密码等要在控制台的「环境变量」里配。");

  if (zipped > SIZE_WARN) {
    console.warn("\n⚠ 已接近 2 MiB 上限，若被拒请检查是否混入了多余文件。");
  }
}

/** 把任意字符串安全地嵌进 PowerShell 单引号字符串（单引号需写成两个）。 */
function psLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

main();
