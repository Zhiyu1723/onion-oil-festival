#!/usr/bin/env node
/**
 * 检查数据库调用是否都加了 `await`。
 *
 * ## 为什么需要这个检查
 *
 * 数据访问层从同步的 `node:sqlite` 迁到了异步的 `mysql2`，所有调用点都要加
 * `await`。麻烦在于**漏加 await 不会报错**：
 *
 *   - `statement.run(...)` 返回的 Promise 被直接丢弃，而 `.run()` 的结果本来
 *     就是「可选使用」，TypeScript 不会报错；
 *   - `.map()` / `.forEach()` 回调里漏 await 会返回一串 Promise 对象，
 *     类型上可能仍然成立。
 *
 * 后果是静默的数据错误，且症状离原因很远。迁移过程中实际踩到的例子：
 *
 *   - `database.prepare("DELETE FROM items ...").run(id)` 缺 await
 *     → 接口返回 200，但记录还在（删除像没生效）；
 *   - `imageUrls.forEach((url, i) => insertImage.run(id, url, i))`
 *     → 图片列表写不进去；
 *   - `claims: claimsStatement.all(row.id)` 放在 `.map()` 里
 *     → 响应里的 `claims` 变成一串 Promise 对象。
 *
 * ## 判定方式
 *
 * 按**括号深度**找出每个 `.prepare(...)` / `.exec(...)` 调用链的结束位置，
 * 再看链尾的 `.run(` / `.get(` / `.all(` 之前有没有 `await`。
 *
 * 宁可误报也不漏报：查不到就报出来，由人判断。
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TERMINALS = ["run", "get", "all"];
/** 数据库对象的命名：以 database 结尾，或恰好是 tx / db。 */
const RECEIVER = /(?:^|[^\w.])((?:\w*[Dd]atabase)|tx|db)\s*$/;

/** 递归收集目录下所有 .ts 文件。 */
function collectTypeScript(directory) {
  const found = [];
  let entries;
  try {
    entries = readdirSync(directory);
  } catch {
    return found;
  }
  for (const entry of entries) {
    const absolute = path.join(directory, entry);
    if (statSync(absolute).isDirectory()) {
      if (entry === "node_modules" || entry === "dist") continue;
      found.push(...collectTypeScript(absolute));
    } else if (entry.endsWith(".ts")) {
      found.push(absolute);
    }
  }
  return found;
}

/** 去掉行尾注释，避免注释里的括号干扰深度计算。 */
function stripLineComment(text) {
  const index = text.indexOf("//");
  return index === -1 ? text : text.slice(0, index);
}

/**
 * 扫描源码，返回所有数据库调用链的位置信息。
 */
function analyze(source) {
  const lines = source.split(/\r?\n/).map(stripLineComment);
  const calls = [];
  let inBlockComment = false;

  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index];

    // 跳过块注释，避免把文档示例当成真实调用。
    if (inBlockComment) {
      if (text.includes("*/")) inBlockComment = false;
      continue;
    }
    if (/^\s*\/\*/.test(text) && !text.includes("*/")) {
      inBlockComment = true;
      continue;
    }
    if (/^\s*\*/.test(text)) continue;

    const match = /\.\s*(prepare|exec)\s*\(/.exec(text);
    if (!match) continue;

    // 确认这是数据库对象的调用。
    // 接收者常常在**上一行**（`await database` 单独一行、`.prepare(` 下一行），
    // 所以要向前回看，而不是只看本行左侧。
    let receiverLine = -1;
    const before = text.slice(0, match.index);
    if (RECEIVER.test(before)) {
      receiverLine = index;
    } else {
      for (let back = index - 1; back >= Math.max(0, index - 3); back -= 1) {
        if (RECEIVER.test(lines[back])) {
          receiverLine = back;
          break;
        }
        // 遇到语句结束就停，避免误认到上一条语句。
        if (/;\s*$/.test(lines[back]) || lines[back].trim() === "") break;
      }
    }
    if (receiverLine === -1) continue;

    // 从 prepare/exec 开始，按括号深度找到这条链上「参数括号闭合」的位置，
    // 再看闭合后是不是紧跟 `.run(` / `.get(` / `.all(`。
    //
    // 这样能正确处理三种形态：
    //   database.prepare(sql).run(x)          —— 单行
    //   await database.prepare(sql)\n  .run(x) —— 多行链
    //   const s = database.prepare(sql)        —— 只存语句对象，不算调用
    let depth = 0;
    let started = false;
    let terminalLine = -1;
    let terminalMethod = "";
    let parameterClosed = false;

    scan: for (
      let cursorLine = index;
      cursorLine < Math.min(lines.length, index + 60);
      cursorLine += 1
    ) {
      const current = lines[cursorLine];
      const from = cursorLine === index ? match.index + match[0].length - 1 : 0;

      for (let position = from; position < current.length; position += 1) {
        const char = current[position];
        if (char === "(") {
          depth += 1;
          started = true;
        } else if (char === ")") {
          depth -= 1;
          if (started && depth === 0) {
            parameterClosed = true;
            // 闭合后可能直接跟终结方法（同一行）。
            const rest = current.slice(position + 1);
            const terminal = new RegExp(
              `^\\s*\\.\\s*(${TERMINALS.join("|")})\\s*\\(`
            ).exec(rest);
            if (terminal) {
              terminalLine = cursorLine;
              terminalMethod = terminal[1];
              break scan;
            }
            // 暂时结束；继续往下几行找跨行的 `.run(` 等。
            continue;
          }
        }
      }

      // 参数括号已经闭合，且这一行（或后续行）以 `.run(` 开头 —— 跨行链。
      if (parameterClosed && cursorLine > index) {
        const terminal = new RegExp(
          `^\\s*\\.\\s*(${TERMINALS.join("|")})\\s*\\(`
        ).exec(current);
        if (terminal) {
          terminalLine = cursorLine;
          terminalMethod = terminal[1];
          break scan;
        }
        // 跨行链最多看几行；遇到分号说明链已结束。
        if (current.trim() === "" || /;\s*$/.test(current)) break scan;
      }
    }

    // prepare 之后没有链上终结方法 → 只是存了语句对象，不是调用点。
    if (terminalLine === -1) {
      if (match[1] === "exec") {
        terminalLine = index;
        terminalMethod = "exec";
      } else {
        continue;
      }
    }

    if (terminalLine === -1) continue;

    // 往前找 await：await 只可能写在整条语句最前面，
    // 因此从接收者所在行继续往上找。
    let hasAwait = false;
    for (let back = receiverLine; back >= Math.max(0, receiverLine - 10); back -= 1) {
      if (/\bawait\b/.test(lines[back])) {
        hasAwait = true;
        break;
      }
      if (back < receiverLine && /;\s*$/.test(lines[back])) break;
      if (back < receiverLine && lines[back].trim() === "") break;
    }

    calls.push({
      start: receiverLine + 1,
      terminal: terminalLine + 1,
      method: terminalMethod,
      hasAwait,
      snippet: lines[receiverLine].trim().slice(0, 76)
    });

    index = terminalLine;
  }

  return calls;
}

const targets = [
  path.join(repoRoot, "apps", "api", "src"),
  path.join(repoRoot, "apps", "api", "test")
];

let problems = 0;
let checked = 0;
let filesWithCalls = 0;

for (const directory of targets) {
  for (const file of collectTypeScript(directory)) {
    const calls = analyze(readFileSync(file, "utf8"));
    if (calls.length === 0) continue;
    filesWithCalls += 1;
    checked += calls.length;

    const missing = calls.filter((call) => !call.hasAwait);
    if (missing.length === 0) continue;

    process.stdout.write(`\n${path.relative(repoRoot, file)}\n`);
    for (const call of missing) {
      problems += 1;
      process.stdout.write(
        `  ⚠ L${call.start} → L${call.terminal}  .${call.method}() 缺少 await\n` +
          `      ${call.snippet}\n`
      );
    }
  }
}

process.stdout.write(
  `\n扫描 ${filesWithCalls} 个文件、${checked} 处数据库调用。\n`
);
if (problems > 0) {
  process.stdout.write(`✗ ${problems} 处缺少 await\n`);
  process.exit(1);
}
process.stdout.write("✓ 全部带 await\n");
