#!/usr/bin/env node
import { requireTokens } from "./design-tokens.mjs";

/**
 * 校验「清华紫做强调色」在 WCAG 对比度下是否可用。
 *
 * ## 为什么必须先算
 *
 * 清华紫是 `#660874`。它做**大面积底**（顶栏、按钮底）没问题，
 * 但做**白底上的小字/图标**会掉到 3.x:1 —— 低于 WCAG AA 正文要求的 4.5:1。
 *
 * 这件事很容易漏，因为紫色够深，肉眼看起来「挺清楚」。但失物招领的字号本来就
 * 偏小（13px 的标签、13px 的地点），又在校园强光下看，正是最吃亏的场景。
 *
 * 所以把「同一个品牌色」拆成两个角色（苹果自己就是这么做的：
 * systemBlue 浅色 `#007aff`、深色 `#0a84ff`，而不是一个值走天下）：
 *   - 做底 + 白字（按钮、选中胶囊）
 *   - 做字 + 浅底（链接、可点文本）
 * 两个角色各自需要不同的明度，否则必有一边不达标。
 *
 * 这个脚本把候选色一次性算完，用比较度而不是感觉来选。
 */

/** sRGB 相对亮度（WCAG 2.1 定义）。 */
function luminance(hex) {
  const h = hex.replace("#", "");
  const full =
    h.length === 3
      ? h
          .split("")
          .map((c) => c + c)
          .join("")
      : h;
  const channels = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** WCAG 判定。AA: 正文 4.5，大字(>=18.66px bold 或 >=24px) 3.0。 */
function verdict(value, large = false) {
  const need = large ? 3.0 : 4.5;
  if (value >= need) return value >= 7 ? "AAA" : "AA ✓";
  return `✗ 不足 (需 ${need})`;
}

const BG = {
  card: "#ffffff",
  page: "#f2f2f7",
  darkCard: "#1c1c1e",
  darkPage: "#000000",
  fill: "#e9e9ee"
};

/**
 * 候选色。分三类：
 *  - 原样清华紫
 *  - 提亮/压暗后的派生色（保持紫调）
 *  - 苹果 systemBlue 作对照基线
 */
const CANDIDATES = {
  "清华紫 原色": "#660874",
  "清华紫 官方(近似)": "#7f1793",
  "清华紫 提亮(做底)": "#8226a0",
  "清华紫 压暗(做字)": "#5c0f6e",
  "清华紫 深(做字)": "#4a0a5c",
  "苹果蓝 基线": "#007aff"
};

/**
 * 淡紫明度阶梯。用户要求「浅紫色，紫色不要太深」。
 *
 * 这类色做**强调色底 + 白字**很舒服（面积大、字号也大），但做**小字**会掉到
 * 4.5:1 以下 —— 失物招领的标签是 13px，属最严格的一档。
 * 所以先把这个阶梯算清楚，才能知道「浅」能浅到哪里、代价是什么。
 */
const LIGHT_LADDER = [
  "#b57ecb",
  "#a86ec2",
  "#9d5fb8",
  "#9655b3",
  "#8e4aab",
  "#8a3fa6",
  "#7f1793",
  "#6f1083",
  "#660874"
];

/** 淡紫在深色模式需要更亮才能压住 #1c1c1e。 */
const LIGHT_LADDER_DARK = [
  "#d4a8e6",
  "#cfa0e2",
  "#c98ae0",
  "#c47fdc",
  "#b96fd4",
  "#c9a0e8"
];

console.log("═══ 一、作为「字色」压在浅底上（需要 4.5:1）═══\n");
const rows = [];
for (const [name, hex] of Object.entries(CANDIDATES)) {
  const onCard = ratio(hex, BG.card);
  const onPage = ratio(hex, BG.page);
  rows.push({ name, hex, onCard, onPage });
  console.log(
    `  ${name.padEnd(20)} ${hex}  白卡上 ${onCard.toFixed(2)} ${verdict(onCard).padEnd(14)} 页面底上 ${onPage.toFixed(2)} ${verdict(onPage)}`
  );
}

console.log("\n═══ 二、作为「底色」配白字（需要 4.5:1）═══\n");
for (const [name, hex] of Object.entries(CANDIDATES)) {
  const r = ratio("#ffffff", hex);
  console.log(`  ${name.padEnd(20)} ${hex}  白字 ${r.toFixed(2)} ${verdict(r)}`);
}

console.log("\n═══ 三、深色模式：压在 #1c1c1e 卡片上（需要 4.5:1）═══\n");
for (const [name, hex] of Object.entries(CANDIDATES)) {
  const r = ratio(hex, BG.darkCard);
  console.log(`  ${name.padEnd(20)} ${hex}  ${r.toFixed(2)} ${verdict(r)}`);
}

// ---- 结论：挑出同时满足两个角色的组合 ----
console.log("\n═══ 四、可用组合（同时满足「做字」与「做底」）═══\n");
const good = Object.entries(CANDIDATES).filter(
  ([, hex]) => ratio(hex, BG.card) >= 4.5 && ratio("#ffffff", hex) >= 4.5
);
if (good.length === 0) {
  console.log("  没有一个候选色能同时满足两个角色 —— 这正是要用两个值的原因。");
  console.log("  下面按「一个色分饰两角」放宽到 AA 大字标准(3.0)看：\n");
  for (const [name, hex] of Object.entries(CANDIDATES)) {
    const a = ratio(hex, BG.card);
    const b = ratio("#ffffff", hex);
    const ok = a >= 3.0 && b >= 3.0;
    console.log(`  ${ok ? "○" : "✗"} ${name.padEnd(20)} 做字 ${a.toFixed(2)}  做底 ${b.toFixed(2)}`);
  }
} else {
  for (const [name, hex] of good) {
    console.log(
      `  ✓ ${name.padEnd(20)} ${hex}  做字 ${ratio(hex, BG.card).toFixed(2)}  做底 ${ratio("#ffffff", hex).toFixed(2)}`
    );
  }
}

// ---- 深色模式需要单独的强调色 ----
console.log("\n═══ 五、深色模式强调色候选（压在 #1c1c1e 上）═══\n");
const DARK_CANDIDATES = {
  "清华紫 原色": "#660874",
  "清华紫 提亮 A": "#a855c7",
  "清华紫 提亮 B": "#b96fd4",
  "清华紫 提亮 C": "#c98ae0",
  "苹果蓝 深色模式": "#0a84ff"
};
for (const [name, hex] of Object.entries(DARK_CANDIDATES)) {
  const r = ratio(hex, BG.darkCard);
  console.log(`  ${name.padEnd(20)} ${hex}  ${r.toFixed(2)} ${verdict(r)}`);
}

// ---- 淡紫明度阶梯：找出「能浅到哪」的边界 ----
console.log("\n═══ 六、淡紫明度阶梯（用户要求「浅紫」）═══\n");
console.log("  做底+白字：面积大、字号大，AA 大字标准 3.0 即可");
console.log("  做小字：13px 标签，必须 4.5\n");
console.log(
  "  色值      做底白字   做字(白卡)   深色模式(#1c1c1e)   判定"
);
console.log("  " + "─".repeat(66));
let bestSurface = null;
let bestText = null;
for (const hex of LIGHT_LADDER) {
  const asSurface = ratio("#ffffff", hex);
  const asText = ratio(hex, BG.card);
  const onDark = ratio(hex, BG.darkCard);
  // 做底：>=3.0 就够（按钮文字一般 15px+ 常规字重也算大字边缘，取 3.0 从严）
  const surfaceOk = asSurface >= 3.0;
  const textOk = asText >= 4.5;
  const tags = [];
  if (surfaceOk) tags.push("可做底");
  if (textOk) tags.push("可做小字");
  if (surfaceOk && !bestSurface) bestSurface = { hex, asSurface };
  if (textOk && !bestText) bestText = { hex, asText };
  console.log(
    `  ${hex}   ${asSurface.toFixed(2).padStart(6)}     ${asText
      .toFixed(2)
      .padStart(6)}       ${onDark.toFixed(2).padStart(6)}          ${
      tags.length ? tags.join(" / ") : "✗ 仅装饰（不可承载文字）"
    }`
  );
}
console.log();
console.log(
  bestSurface
    ? `  → 最浅的可用「底」色：${bestSurface.hex}（白字对比 ${bestSurface.asSurface.toFixed(2)}）`
    : "  → 阶梯里没有能达标做底的色"
);
console.log(
  bestText
    ? `  → 最浅的可用「小字」色：${bestText.hex}（白卡对比 ${bestText.asText.toFixed(2)}）`
    : "  → 阶梯里没有能达标做小字的色"
);
console.log(
  "  注意：这两个值**不同**。同一个浅紫无法同时胜任——这正是要用两个值的原因。"
);

console.log("\n═══ 七、淡紫在深色模式的可用区间 ═══\n");
for (const hex of LIGHT_LADDER_DARK) {
  const onDark = ratio(hex, BG.darkCard);
  const ok = onDark >= 4.5;
  console.log(
    `  ${hex}   压在 #1c1c1e 上 ${onDark.toFixed(2)} ${ok ? "AA ✓ 可做小字" : "仅做底/装饰"}`
  );
}

/**
 * 方案 B：浅紫做底 + 深紫做字。
 *
 * 比「浅紫底 + 白字」更可取：文字是深色压浅底，对比度天然更高，
 * 观感也更轻盈（不会出现「浅底上搁白字」那种发灰的感觉）。
 * 而且这样「浅紫」可以用得非常浅，因为它不再需要承担对比度责任 ——
 * 承担对比度的是压在上面的深紫字。
 */
console.log("\n═══ 八、方案 B：浅紫底 + 深紫字（推荐）═══\n");
const SURFACES = ["#f3e8f8", "#efe0f6", "#ead9f3", "#e6d2f0", "#ddc4ea"];
const TEXTS = ["#660874", "#7f1793", "#6f1083", "#8a3fa6"];
console.log("  底色       字色        对比度    判定（小字需 4.5）");
console.log("  " + "─".repeat(54));
for (const surface of SURFACES) {
  for (const text of TEXTS) {
    const r = ratio(text, surface);
    const ok = r >= 4.5;
    if (ok) {
      console.log(
        `  ${surface}   ${text}   ${r.toFixed(2).padStart(6)}    AA ✓`
      );
    }
  }
}
console.log();
console.log("  关键：这种组合下「浅紫」可以浅到 #ead9f3 / #e6d2f0 仍然完全可读，");
console.log("  因为对比度由上面的深紫字承担，底色只负责「轻」而不负责「清楚」。");
console.log("  而白字方案里，底色必须自己足够深（#b57ecb 已是下限），浅不下去。");

console.log("\n═══ 九、风格稿的奶油黄按钮（必须 4.5:1）═══\n");
/*
 * 为什么单独校验这一组：设计稿把紫色头部上的主按钮画成了**奶油黄**。
 * 黄底上最容易顺手写白字 —— 那是 1.24:1，几乎等于看不见。
 * 这里把「奶油黄只能配深字」这件事钉在校验脚本里，改色时会立刻暴露。
 *
 * 按钮字号是 28rpx（14px），**不满足**大字的放宽条件（>=18.66px 粗体或 >=24px），
 * 所以必须按最严格的 4.5:1 要求，不能按 3.0 放行。
 */
const CREAM = "#f5e7b4";
const CREAM_DEEP = "#ecdb9c";
/*
 * 头部底色从令牌读，不写死。
 *
 * 这一行原本写的是 `#6b0d7b`（旧的深紫）。配色换成概念图的浅紫之后，
 * 它算的就是一个**屏幕上已经不存在的颜色**了 —— 参考性的历史结论可以带旧值，
 * 但「奶油黄按钮压在头部上够不够显眼」是当前事实，必须用当前的值。
 */
const HERO_FROM = requireTokens(["--hero-from"])["--hero-from"];
const CREAM_PAIRS = [
  ["按钮文字（--ink）", "#24172f", CREAM],
  ["按压态按钮文字（--ink）", "#24172f", CREAM_DEEP],
  ["误用白字（反面教材）", "#ffffff", CREAM],
  ["按钮色压在头部紫上（非文字）", CREAM, HERO_FROM]
];
for (const [label, fg, bg] of CREAM_PAIRS) {
  const r = ratio(fg, bg);
  console.log(
    `  ${label.padEnd(26)} ${fg} on ${bg}  ${r.toFixed(2).padStart(6)}  ${verdict(r)}`
  );
}
console.log();
console.log("  结论：奶油黄按钮的文字必须用墨色。白字在奶油黄上只有 1.24:1，不可读；");
console.log("  墨色在正常态 13.70:1、按压态 12.25:1，两态都在安全区。");

console.log("\n" + "─".repeat(64));
console.log("说明：身体文字（15px）必须 4.5:1；只有 >=18.66px 粗体或 >=24px 才可放宽到 3.0。");
console.log("失物招领的标签是 13px，属于最严格的一档，不能按大字标准放行。");
