/**
 * 确保 `config.local.ts` 存在。
 *
 * ## 为什么需要它
 *
 * `config.local.ts` 是 `.gitignore` 的（可能含本机局域网 IP 或云托管环境 ID），
 * 而 `config.ts` 是**静态 import** 它：
 *
 * ```ts
 * import { cloudEnvId, localApiBaseUrl } from "./config.local";
 * ```
 *
 * 于是全新 clone（或解压提交包）之后直接跑 `npm run typecheck`，会停在
 *
 *     miniprogram/config.ts(1,45): error TS2307:
 *     Cannot find module './config.local' or its corresponding type declarations.
 *
 * 微信开发者工具同样会报模块缺失。**这是实测出来的**：把提交包解压到干净目录、
 * `npm ci` 之后跑 `npm run typecheck`，就是这个错误。
 *
 * 模板文件 `config.local.example.ts` 的注释里写了「复制成 config.local.ts」，
 * 但那要人记得做，而且没有任何一处会**自动**做 —— 于是每个新人都会先撞一次。
 * 这个脚本把那一步补上，接进 `npm test` 与 `postinstall`。
 *
 * ## 两条硬约束
 *
 * 1. **绝不覆盖已存在的文件**。它可能装着开发者的局域网 IP 或云托管环境 ID，
 *    覆盖掉会让人莫名其妙地连不上后端。
 * 2. **默认值必须是「谁都能跑」的那一组**：两个常量都留空，于是 `config.ts`
 *    退回按环境区分的默认地址（开发版 127.0.0.1），不需要任何个人配置。
 *
 * 用法：
 *   node scripts/ensure-miniapp-config.mjs           # 缺了就补，已存在则不动
 *   node scripts/ensure-miniapp-config.mjs --check    # 只报告，不写文件
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");
const miniprogram = path.join(repoRoot, "apps", "miniapp", "miniprogram");
const localFile = path.join(miniprogram, "config.local.ts");
const exampleFile = path.join(miniprogram, "config.local.example.ts");

const checkOnly = process.argv.includes("--check");

if (existsSync(localFile)) {
  const size = readFileSync(localFile, "utf8").length;
  console.log(
    `  config.local.ts 已存在（${size} 字符），保持不变 —— 它可能装着本机局域网地址或云托管环境 ID。`
  );
  process.exit(0);
}

if (checkOnly) {
  console.log(
    "  ★ 缺少 config.local.ts（config.ts 静态 import 它，类型检查与开发者工具都会报模块缺失）。" +
      "跑 `node scripts/ensure-miniapp-config.mjs` 可以补一份默认值。"
  );
  process.exit(1);
}

/*
 * 从模板取。模板本身就带完整注释，直接复制能让人打开就有说明可看；
 * 万一模板也不在（异常情况），退回一份最小可用内容，不让脚本失败。
 */
const content = existsSync(exampleFile)
  ? readFileSync(exampleFile, "utf8")
  : [
      "// 由 scripts/ensure-miniapp-config.mjs 生成（模板缺失时的兜底）。",
      "// 两个都留空 = 用 config.ts 里按环境区分的默认地址（开发版 127.0.0.1）。",
      'export const cloudEnvId = "";',
      'export const localApiBaseUrl = "";',
      ""
    ].join("\n");

writeFileSync(localFile, content, "utf8");
console.log(
  "  ✓ 已生成 config.local.ts（两个常量都留空 = 开发版直连 127.0.0.1）。" +
    "真机调试请跑 `npm run miniapp:lan`，发布上线请跑 `npm run miniapp:cloud`。"
);
