#!/usr/bin/env node
/**
 * 检查 WXSS 里已知会「悄悄变差」的动效写法。
 *
 * ## 为什么需要这个检查
 *
 * 动效的错误几乎不会报错、也不会让测试失败：页面照样打开，只是手感变差。
 * 而手感变差是渐进的 —— 第一个 `transition: all` 没人察觉，等到十个组件
 * 各有一套曲线时，整体节奏已经散了，那时再回头改成本极高。
 * 这和 `check-await.mjs` 要解决的是同一类问题：**静默劣化**。
 *
 * 所以这里只查「有客观依据、不需要审美判断」的项。凡是需要感受才能判断的
 * （这条曲线好不好看、这处该不该动），一律留给人和真机，不在这里假装能查。
 *
 * ## 判定依据
 *
 * 每条规则都对应一个具体的坏后果，不是风格偏好：
 *
 *  1. `transition: all` —— 会把 border-radius、box-shadow、字体一起卷进过渡。
 *     既慢，又在没打算做动画的地方产生动画。
 *  2. `ease-in` 用于 UI —— 起步极慢，正好拖住用户正在注视的那一刻。
 *     同样 200ms，`ease-out` 感觉比 `ease-in` 快。
 *  3. `scale(0)` 入场 —— 现实里没有东西从「无」出现；应为 0.9~0.97 + 透明度。
 *  4. 动画 transform / opacity 之外的位移属性（top/left/width/height/margin）
 *     —— 每一帧都触发重排，长列表里会直接掉帧。
 *  5. `@keyframes` 用在可高频触发的元素上（按钮、chip、提示条）
 *     —— 关键帧每次从头播，无法从当前值重定向；连点两下会看到重启的跳变。
 *  6. 时长超过 300ms 且不是明确的一次性入场 —— 超过的都是可疑的。
 *
 * 前五条是硬失败；第六条默认警告，因为「一次性入场」是合法例外。
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MINIAPP_ROOT = path.join(repoRoot, "apps", "miniapp", "miniprogram");

const failures = [];
const warnings = [];

function fail(file, line, rule, detail) {
  failures.push(`${path.relative(repoRoot, file)}:${line}  ${rule}\n      ${detail}`);
}
function warn(file, line, rule, detail) {
  warnings.push(`${path.relative(repoRoot, file)}:${line}  ${rule}\n      ${detail}`);
}

/** 收集 .wxss 文件。 */
function collect(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) collect(full, out);
    else if (entry.endsWith(".wxss")) out.push(full);
  }
  return out;
}

/** 去掉注释，避免把注释里举的反例当成真实写法。 */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

/**
 * 解析时长：直接 ms/s 字面量，或 `var(--dur-x)` 指向的字面量。
 * 无法解析时返回 null（不猜）。
 */
function parseDuration(raw, tokenMap) {
  const text = String(raw).trim();
  const varMatch = text.match(/var\(\s*--([a-z0-9-]+)\s*\)/i);
  if (varMatch) {
    const target = tokenMap.get(varMatch[1]);
    if (!target) return null;
    return parseDuration(target, tokenMap);
  }
  const msMatch = text.match(/^([\d.]+)ms$/i);
  if (msMatch) return Number(msMatch[1]);
  const sMatch = text.match(/^([\d.]+)s$/i);
  if (sMatch) return Number(sMatch[1]) * 1000;
  return null;
}

/** 从整份文件里建 token 表。 */
function buildTokenMap(text) {
  const map = new Map();
  const re = /--([a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let m;
  while ((m = re.exec(text))) map.set(m[1], m[2].trim());
  return map;
}

const files = collect(MINIAPP_ROOT);
let checked = 0;

for (const file of files) {
  const raw = readFileSync(file, "utf8");
  const clean = stripComments(raw);
  const tokenMap = buildTokenMap(clean);
  const lines = clean.split("\n");
  checked += 1;

  // 收集本文件所有 @keyframes 名，供规则 5 使用
  const keyframeNames = new Set();
  for (const m of clean.matchAll(/@keyframes\s+([\w-]+)/g)) {
    keyframeNames.add(m[1]);
  }

  lines.forEach((line, i) => {
    const n = i + 1;
    const t = line.trim();

    // 规则 1：transition: all
    if (/^transition\s*:\s*all\b/i.test(t) || /transition\s*:\s*all\b/i.test(t)) {
      fail(file, n, "transition: all", "会把无关属性（圆角、阴影、字体）一起卷进过渡，应逐个列出属性。");
    }

    // 规则 2：ease-in（用于 UI）
    // 允许出现在注释掉的反例里（已 strip），也允许 `ease-in-out`。
    if (/(?:timing-function|animation|transition)[^;]*\bease-in\b(?!-out)/i.test(t) &&
        !/ease-in-out/i.test(t)) {
      fail(file, n, "ease-in", "起步极慢，会拖住用户正在注视的那一刻；进出场应使用 --ease-out 或 --ease-sheet。");
    }

    // 规则 3：scale(0)
    if (/scale\(\s*0\s*\)/i.test(t) || /scale[XY]?\(\s*0\s*\)/i.test(t)) {
      fail(file, n, "scale(0) 入场", "应从 0.9~0.97 起步（配合 opacity），从 0 放大读起来像「凭空冒出来」。");
    }

    // 规则 4：动画非合成属性
    if (/transition[^;]*:\s*[^;]*\b(top|left|right|bottom|width|height|margin|padding)\b/i.test(t)) {
      // height 用于手风琴是官方认可的唯一例外
      if (!/\bheight\b/i.test(t) || !/accordion|手风琴/i.test(clean)) {
        fail(file, n, "过渡重排属性", "top/left/width/height/margin 每帧都触发布局；位移请用 transform。");
      }
    }

    // 规则 6：时长 > 300ms（除一次性入场外）
    const durMatch = t.match(/^\s*(?:animation|transition)-duration\s*:\s*([^;]+);/i) ||
                     t.match(/^\s*(?:animation|transition)\s*:\s*[^;]*?\b([\d.]+m?s)\b/i);
    if (durMatch) {
      const ms = parseDuration(durMatch[1], tokenMap);
      if (ms !== null && ms > 300) {
        const isEnter = /enter|arrive|panel|sheet|modal/i.test(t) ||
                        /hero-arrive|gate-panel/i.test(t);
        // 无限循环的加载指示器是合法例外：它的时长是「转一圈的时间」，
        // 不是「动画持续时间」，本来就应该一直转到数据到达。
        // 不排除它的话，每次跑都会稳定地报这 4 条，最后没人再看这个脚本。
        const isSpinner = /infinite/i.test(t);
        if (!isEnter && !isSpinner) {
          warn(file, n, `时长 ${ms}ms 偏长`, "常规 UI 动效应在 300ms 以内；只有一次性入场可以更长。");
        }
      }
    }
  });

  // 规则 5：@keyframes 用在可高频触发的元素上
  // 只看「animation: <keyframes名>」出现在哪些选择器块里。
  const blockRe = /([^{}]+)\{([^{}]*)\}/g;
  for (const m of clean.matchAll(blockRe)) {
    const selector = m[1].trim().replace(/\s+/g, " ");
    const body = m[2];
    const animMatch = body.match(/animation\s*:\s*([\w-]+)/);
    if (!animMatch) continue;
    if (!keyframeNames.has(animMatch[1])) continue;
    if (selector.startsWith("@")) continue;
    // 高频元素：按压反馈要能连续触发，关键帧会把动画重置回起点。
    if (/\b(button|chip|tabbar|toggle|switch)\b/i.test(selector)) {
      fail(
        file,
        clean.slice(0, m.index).split("\n").length,
        "关键帧用在可连点元素上",
        `选择器「${selector.slice(0, 60)}」可被连续点击；@keyframes 每次从头播，连点会看到重启跳变，应用 transition 从当前值重定向。`
      );
    }
  }
}

if (failures.length > 0) {
  console.error(`动效检查未通过，共 ${failures.length} 项：\n`);
  for (const f of failures) console.error(`  - ${f}`);
}
if (warnings.length > 0) {
  console.warn(`\n另有 ${warnings.length} 项待人工判断：\n`);
  for (const w of warnings) console.warn(`  - ${w}`);
}
if (failures.length === 0 && warnings.length === 0) {
  console.log(`动效检查通过：${checked} 个 WXSS 文件，未发现已知的动效反模式。`);
}

process.exit(failures.length > 0 ? 1 : 0);
