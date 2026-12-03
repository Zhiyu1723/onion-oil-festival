#!/usr/bin/env node
/**
 * 生成并写入管理页口令 `ADMIN_TOKEN`。
 *
 * 直接改 `.env` 而不是让人手输，是因为手输的口令通常太短，
 * 而这条口令是管理页（可改可删全站数据）的唯一凭据。
 *
 * 只**追加或替换** `ADMIN_TOKEN` 这一行，绝不动 `.env` 里的其他内容——
 * 里面还有 WX_APPID / WX_APPSECRET 等不能丢的配置。
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const root = process.cwd();
const envPath = path.join(root, ".env");
const examplePath = path.join(root, ".env.example");

const TOKEN_BYTES = 24;
const token = randomBytes(TOKEN_BYTES).toString("hex");

if (process.argv.includes("--print")) {
  console.log(token);
  process.exit(0);
}

let content = "";
if (existsSync(envPath)) {
  content = readFileSync(envPath, "utf8");
} else if (existsSync(examplePath)) {
  // 没有 .env 时以示例为骨架，省得用户对着空文件猜格式。
  content = readFileSync(examplePath, "utf8");
  console.log("未找到 .env，已按 .env.example 生成骨架。");
}

const line = `ADMIN_TOKEN=${token}`;
const pattern = /^[ \t]*ADMIN_TOKEN[ \t]*=.*$/m;

if (pattern.test(content)) {
  content = content.replace(pattern, line);
  console.log("已更新 .env 中已有的 ADMIN_TOKEN。");
} else {
  if (content.length > 0 && !content.endsWith("\n")) {
    content += "\n";
  }
  content +=
    `\n# —— 管理后台口令 ——\n` +
    `# 打开 http://<你的电脑 IP>:3001/admin 时输入这串口令。\n` +
    `# 能改、能删全站数据，不要提交到仓库、也不要发给别人。\n` +
    `${line}\n`;
  console.log("已在 .env 中写入新的 ADMIN_TOKEN。");
}

writeFileSync(envPath, content, "utf8");

console.log("");
console.log(`  管理口令：${token}`);
console.log("");
console.log("  下一步：重启后端服务（npm run dev）后生效，");
console.log(`  然后打开 http://localhost:3001/admin 输入上面的口令。`);
