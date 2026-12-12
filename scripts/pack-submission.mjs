/**
 * 生成提交包（源码 ZIP + 文件清单）。
 *
 * ## 为什么是 .mjs 而不是 .py
 *
 * 第一版写成 Python，跑得通 —— 但只是在**我这台机器**上。这台机器的
 * `python` 其实指向应用商店的占位程序（exit 9009），真正的解释器在一个
 * 带版本号的用户目录里。于是 `npm run pack:submission` 对别人（以及评审员）
 * 直接失败。一个「用来交付的脚本」自己都不可复现，是自相矛盾的。
 *
 * 所以改成纯 Node：仓库本来就要求 Node 24+，`node:zlib` 从 22 起自带
 * `crc32`，手写 ZIP 容器只需要几十行，不再有任何额外前置条件。
 *
 * ## 这个脚本判断的是「哪些东西该进包」
 *
 * 提交要求「源代码 + 编译后软件（如存在）+ 运行说明 + 必要数据文件」，
 * 并且「确保成果可以完整复现」。难点不在压缩，而在取舍：
 *
 * - `.devtools/`（7.9 万个文件、含本机数据库）—— 由 `npm run db:setup` 重新
 *   生成，进包只会让压缩包膨胀百倍；
 * - `node_modules/` —— 由 `package-lock.json` 锁定版本重装；
 * - `dist-cloudrun/*.zip` —— 云托管代码包的历史快照（16 个同名 zip），
 *   而且云托管本来就在容器里现场构建；**一个都不该进包**，
 *   否则评审员分不清哪个是准的；
 * - `preview-qr*` / `wechat-runtime.png` —— 含体验版入口，`.gitignore` 明确不入库；
 * - `config.local.ts` —— 含本机局域网 IP / 云托管环境 ID，由 `postinstall` 生成。
 *   但它的**模板** `config.local.example.ts` 必须进包，否则新环境跑不起来。
 *
 * ## 用白名单而不是黑名单
 *
 * 目录里随时可能新增本机产物（数据库、缓存、截图）。黑名单是「我已知哪些该排除」，
 * 白名单是「我确认哪些该包含」—— 前者会在新增产物时静默把不该给的东西打进去。
 * 实测第一次打白名单就漏了 `apps/api/data/` 与 `apps/api/uploads/`，
 * 是结尾的自检抓出来的。
 *
 * 用法：
 *   node scripts/pack-submission.mjs               # 打包 + 自检
 *   node scripts/pack-submission.mjs --fixup       # 额外把提交说明也收进包
 *   node scripts/pack-submission.mjs --out <目录>  # 指定输出目录
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deflateRawSync, crc32 } from "node:zlib";

const repo = path.resolve(import.meta.dirname, "..");

// 进包的顶层项。不在这个列表里的一律不进包。
const INCLUDE = [
  "apps",
  "scripts",
  "docs",
  "frontend-qa/mockup", // 四页风格稿预览 + 对比图
  "frontend-qa/concept-home.jpg",
  "frontend-qa/mascot-source.jpg",
  "Dockerfile",
  ".dockerignore",
  "package.json",
  "package-lock.json",
  "project.config.json",
  "README.md",
  ".env.example"
];

// 位于 INCLUDE 目录内、但属于本机产物或生成物的相对路径。
// `config.local.ts` 被排除，但 `config.local.example.ts` 必须留下 ——
// 后者是前者的模板，`postinstall` 靠它补出一份默认配置。
const EXCLUDE_DIRS = new Set(["node_modules", "dist", "__pycache__", ".git", ".devtools"]);
const EXCLUDE_RELPATHS = ["apps/api/data", "apps/api/uploads"];
const EXCLUDE_SUFFIX = [".log", ".pyc", ".tsbuildinfo"];
const EXCLUDE_NAMES = new Set(["config.local.ts", "project.private.config.json"]);

const MAX_FILE_BYTES = 3 * 1024 * 1024;

function shouldTake(relPath) {
  const parts = relPath.split("/");
  if (parts.some((part) => EXCLUDE_DIRS.has(part))) return false;
  const name = parts[parts.length - 1];
  if (EXCLUDE_NAMES.has(name)) return false;
  if (EXCLUDE_SUFFIX.some((suffix) => name.endsWith(suffix))) return false;
  if (EXCLUDE_RELPATHS.some((rel) => relPath === rel || relPath.startsWith(`${rel}/`))) return false;
  return true;
}

function walkFiles(absDir, relDir, out) {
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const abs = path.join(absDir, entry.name);
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (EXCLUDE_DIRS.has(entry.name)) continue;
      walkFiles(abs, rel, out);
    } else if (entry.isFile() && shouldTake(rel)) {
      out.push(rel);
    }
  }
}

function collect() {
  const files = [];
  for (const entry of INCLUDE) {
    const abs = path.join(repo, entry);
    if (!existsSync(abs)) continue;
    if (statSync(abs).isFile()) {
      if (shouldTake(entry)) files.push(entry);
      continue;
    }
    walkFiles(abs, entry, files);
  }
  return [...new Set(files)].sort();
}

/**
 * 手写 ZIP 容器。
 *
 * Node 没有内置的 zip 写入器，而为了一个打包脚本引入依赖（archiver / jszip）
 * 不值得 —— 目录里多一个依赖，复现时就多一个可能装不上的东西。
 * ZIP 的格式本身很直白：本地文件头 + 压缩数据，最后跟一份中央目录。
 *
 * 只写「stored / deflate」这一种情形，不加密、不写 ZIP64（本包远小于 4 GB）。
 */
function writeZip(outPath, entries) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, "utf8");
    const crc = crc32(data) >>> 0;
    const deflated = deflateRawSync(data, { level: 9 });
    // 压不小就别压，省得为负收益付解压成本。
    const useDeflate = deflated.length < data.length;
    const payload = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // 本地文件头签名
    local.writeUInt16LE(20, 4); // 解压所需版本 2.0
    local.writeUInt16LE(0x0800, 6); // 文件名是 UTF-8（中文路径必需）
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); // 修改时间：置 0 让同样的输入产出同样的包
    local.writeUInt16LE(0, 12); // 修改日期
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBytes, payload);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); // 中央目录头签名
    dir.writeUInt16LE(20, 4); // 创建版本
    dir.writeUInt16LE(20, 6); // 解压所需版本
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(method, 10);
    dir.writeUInt16LE(0, 12);
    dir.writeUInt16LE(0, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(payload.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(nameBytes.length, 28);
    dir.writeUInt16LE(0, 30);
    dir.writeUInt16LE(0, 32);
    dir.writeUInt16LE(0, 34);
    dir.writeUInt16LE(0, 36);
    dir.writeUInt32LE(0, 38);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, nameBytes);

    offset += local.length + nameBytes.length + payload.length;
  }

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); // 中央目录结束标记
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  writeFileSync(outPath, Buffer.concat([...chunks, centralBuf, end]));
}

function main() {
  const argv = process.argv.slice(2);
  const outFlag = argv.indexOf("--out");
  const outDir = outFlag >= 0 && argv[outFlag + 1] ? path.resolve(argv[outFlag + 1]) : path.join(repo, "submission");
  const fixup = argv.includes("--fixup");
  mkdirSync(outDir, { recursive: true });

  const files = collect();
  const tooBig = files.filter((rel) => statSync(path.join(repo, rel)).size > MAX_FILE_BYTES);
  if (tooBig.length > 0) {
    console.log("  ★ 以下文件超过大小上限，请确认是否真该进包：");
    for (const rel of tooBig) console.log(`    ${rel}`);
  }
  const total = files.reduce((sum, rel) => sum + statSync(path.join(repo, rel)).size, 0);

  console.log(`  将打包 ${files.length} 个文件，未压缩 ${(total / 1024 / 1024).toFixed(1)} MB`);
  console.log("  === 按顶层目录分布 ===");
  const byTop = new Map();
  for (const rel of files) {
    const top = rel.split("/")[0];
    const slot = byTop.get(top) ?? { n: 0, bytes: 0 };
    slot.n += 1;
    slot.bytes += statSync(path.join(repo, rel)).size;
    byTop.set(top, slot);
  }
  for (const [top, slot] of [...byTop].sort((a, b) => b[1].bytes - a[1].bytes)) {
    console.log(`    ${top.padEnd(22)} ${String(slot.n).padStart(4)} 个   ${(slot.bytes / 1024).toFixed(1).padStart(9)} KB`);
  }

  // 清单：评审员不必解压就知道包里有什么，也便于校验完整性。
  const manifestLines = [
    "宝贝回家 · 沐沐寻物 —— 提交包文件清单",
    `共 ${files.length} 个文件，未压缩 ${(total / 1024 / 1024).toFixed(2)} MB`,
    "",
    "每行格式：SHA256前12位  字节数  相对路径",
    ""
  ];
  const zipEntries = [];
  for (const rel of files) {
    const data = readFileSync(path.join(repo, rel));
    const digest = createHash("sha256").update(data).digest("hex").slice(0, 12);
    manifestLines.push(`${digest}  ${String(data.length).padStart(9)}  ${rel}`);
    zipEntries.push({ name: `guixun/${rel}`, data });
  }
  if (fixup) {
    // 交付说明与源文件同级放进去，评审员解压就能看到「这是什么、怎么跑」。
    for (const extra of ["交付物清单与运行说明.md", "交付物清单与运行说明.pdf", "说明文档（README）.pdf"]) {
      const abs = path.join(outDir, extra);
      if (existsSync(abs)) {
        zipEntries.push({ name: `guixun/提交说明/${extra}`, data: readFileSync(abs) });
        manifestLines.push(`${"（提交说明）".padEnd(12)}  ${String(statSync(abs).size).padStart(9)}  提交说明/${extra}`);
      }
    }
  }
  manifestLines.push("");
  const manifestPath = path.join(outDir, "MANIFEST.txt");
  const manifestData = Buffer.from(`${manifestLines.join("\n")}`, "utf8");
  writeFileSync(manifestPath, manifestData);
  zipEntries.push({ name: "guixun/MANIFEST.txt", data: manifestData });
  zipEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  console.log(`\n  清单：${path.relative(repo, manifestPath)}`);

  const zipPath = path.join(outDir, "guixun-submission-source.zip");
  rmSync(zipPath, { force: true });
  writeZip(zipPath, zipEntries);
  console.log(`  压缩包：${path.relative(repo, zipPath)}  ${(statSync(zipPath).size / 1024 / 1024).toFixed(1)} MB`);

  // 回到包里，用真实的解压来验证 —— 不是「以为写进去了」。
  const names = new Set(listZipNames(zipPath));
  const mustHave = [
    "guixun/README.md",
    "guixun/package.json",
    "guixun/package-lock.json",
    "guixun/Dockerfile",
    "guixun/project.config.json",
    "guixun/apps/miniapp/miniprogram/app.json",
    "guixun/apps/miniapp/miniprogram/app.wxss",
    "guixun/apps/miniapp/miniprogram/config.local.example.ts",
    "guixun/apps/api/src/server.ts",
    "guixun/apps/api/src/landmarks.ts",
    "guixun/apps/web/src/main.tsx",
    "guixun/docs/landmarks.md",
    "guixun/MANIFEST.txt"
  ];
  console.log("\n  === 关键文件自检 ===");
  const missing = mustHave.filter((name) => !names.has(name));
  if (missing.length > 0) {
    for (const name of missing) console.log(`    ★ 缺失：${name}`);
    return 1;
  }
  console.log(`    ✓ ${mustHave.length} 项关键文件全部在包内`);

  const forbidden = ["node_modules/", ".devtools/", "config.local.ts", "dist-cloudrun/", "preview-qr", "apps/api/uploads/", "apps/api/data/"];
  const leaked = forbidden.filter((pat) => [...names].some((name) => name.includes(pat)));
  if (leaked.length > 0) {
    for (const pat of leaked) console.log(`    ★ 不该进包的路径出现在包里：${pat}`);
    return 1;
  }
  console.log("    ✓ 本机产物（node_modules / 数据库 / 上传图片 / 云托管旧包 / 二维码）均未进包");
  return 0;
}

/** 只读出中央目录里的文件名，用来做自检（不依赖解压库）。 */
function listZipNames(zipPath) {
  const buf = readFileSync(zipPath);
  // 从尾部往回找中央目录结束标记。
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("ZIP 里找不到中央目录结束标记");
  const count = buf.readUInt16LE(end + 10);
  let cursor = buf.readUInt32LE(end + 16);
  const names = [];
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) throw new Error("中央目录头签名不符");
    const nameLen = buf.readUInt16LE(cursor + 28);
    names.push(buf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8"));
    cursor += 46 + nameLen + buf.readUInt16LE(cursor + 30) + buf.readUInt16LE(cursor + 32);
  }
  return names;
}

process.exit(main());
