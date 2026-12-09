/**
 * 紫色配色体检。
 *
 * ## 为什么需要它
 *
 * 1. **配色值是三份副本**。头部紫同时写在 app.wxss（`--nav-bg`）、app.json
 *    （`navigationBarBackgroundColor`）和 app.ts（`wx.setNavigationBarColor`）里 ——
 *    前两个走 WXSS，第三个走原生层，读不到 CSS 自定义属性，只能各写一份。
 *    漏改任何一处，页面顶部就会露出一条颜色不同的带子，而这种「差一点点」
 *    在真机上很容易被当成渲染问题而不是配置问题。
 *
 * 2. **对比度会随配色一起变**。头部紫从原来的深紫（H=289°）换成概念图的
 *    浅紫（H=273°）时，压在上面的白字对比度从 11.34:1 掉到 6.46:1 ——
 *    仍然达标，但余量小了一半。下次再往浅里调一点就可能跌破 4.5:1，
 *    而那种失败在视觉上不明显（字还是能看见），必须靠算。
 *
 * 3. **对比度检查脚本原先各自维护了一份 token 副本**，注释里写着「下面会断言
 *    它们与文件一致」，而那个断言从未实现 —— 副本可以静默漂移，脚本拿旧值
 *    算出一堆「达标」而屏幕上已经是另一组颜色。现在统一从 app.wxss 解析
 *    （scripts/design-tokens.mjs），本脚本再补上另外两处副本的一致性校验。
 *
 * 只报告，不自动改：配色是设计决策，脚本只负责让「改漏了」和「看不出来了」
 * 立刻可见。
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { APP_WXSS, composite, contrast, relativeLuminance, requireTokens } from "./design-tokens.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");
const miniapp = path.join(repoRoot, "apps", "miniapp", "miniprogram");

const failures = [];
const notes = [];

function report(ok, label, detail) {
  console.log(`  ${ok ? "✓" : "★"} ${label.padEnd(40)} ${detail}`);
  if (!ok) {
    failures.push(`${label} —— ${detail}`);
  }
}

/* ---------------------------------------------------------------- */
/* 一、令牌读取                                                      */
/* ---------------------------------------------------------------- */

const T = requireTokens([
  "--paper",
  "--paper-raised",
  "--paper-deep",
  "--ink",
  "--ink-soft",
  "--line",
  "--line-strong",
  "--accent",
  "--accent-deep",
  "--accent-mid",
  "--accent-soft",
  "--accent-faint",
  "--hero-from",
  "--hero-to",
  "--nav-bg",
  "--cream"
]);

console.log("═══ 一、紫色色阶本身（口诀：越浅越只能当底，越深才越能当字）═══\n");

/** [名字, 前景, 背景, 下限] —— 都是项目里真实出现的配对。 */
const PAIRS = [
  ["白字压在实底紫上（选中态 chip）", "#ffffff", T["--accent"], 4.5],
  ["深紫字压在浅紫底上", T["--accent-deep"], T["--accent-soft"], 4.5],
  ["深紫字压在页面上", T["--accent-deep"], T["--paper"], 4.5],
  ["中间紫字压在白卡上", T["--accent-mid"], T["--paper-raised"], 4.5],
  ["主紫字压在白卡上", T["--accent"], T["--paper-raised"], 4.5],
  ["主紫作图形/边框（白卡上）", T["--accent"], T["--paper-raised"], 3.0],
  ["次要字压在页面底色上", T["--ink-soft"], T["--paper-deep"], 4.5],
  ["正文墨色压在页面上", T["--ink"], T["--paper"], 4.5],
  ["白色卡片压在页面上（可分辨）", T["--paper-raised"], T["--paper"], 1.0]
];

for (const [label, fg, bg, min] of PAIRS) {
  const value = contrast(fg, bg);
  report(value >= min, label, `${fg} on ${bg} = ${value.toFixed(2)}:1（需 ${min}）`);
}

console.log("\n═══ 二、头部渐变上的文字（这是最容易随改色掉下界的一处）═══\n");

/*
 * 头部上的文字有三档，都用「白色 + 不透明度」表达。
 * 必须先合成再算对比度 —— 直接拿 #ffffff 去算会高估：
 * 副标题实际是 90% 白压在紫上，比纯白暗一截。
 */
const HEADER_TEXT = [
  ["主标题（纯白）", 1.0, 4.5],
  ["副标题（白 90%）", 0.9, 4.5],
  ["眉题（白 82%）", 0.82, 4.5]
];

for (const [endName, endColor] of [
  ["起色端", T["--hero-from"]],
  ["终色端", T["--hero-to"]]
]) {
  for (const [label, alpha, min] of HEADER_TEXT) {
    const effective = composite("#ffffff", alpha, endColor);
    const value = contrast(effective, endColor);
    report(
      value >= min,
      `${endName} · ${label}`,
      `合成 ${effective} = ${value.toFixed(2)}:1（需 ${min}）`
    );
  }
}

// 奶油黄主按钮压在头部上：它靠「与背景的对比」被看见，属非文字元素，需 3.0
{
  const value = contrast(T["--cream"], T["--hero-from"]);
  report(value >= 3.0, "奶油黄按钮压在头部上", `${value.toFixed(2)}:1（需 3.0）`);
}

console.log("\n═══ 三、三处头部紫副本必须一致 ═══\n");

const appJson = JSON.parse(readFileSync(path.join(miniapp, "app.json"), "utf8"));
const appTs = readFileSync(path.join(miniapp, "app.ts"), "utf8");
const tsMatch = /setNavigationBarColor\(\{[\s\S]*?backgroundColor:\s*"(#[0-9a-fA-F]{6})"/.exec(appTs);

report(
  T["--nav-bg"] === T["--hero-from"],
  "app.wxss：--nav-bg == --hero-from",
  `${T["--nav-bg"]} vs ${T["--hero-from"]}`
);
report(
  appJson.window?.navigationBarBackgroundColor?.toLowerCase() === T["--nav-bg"],
  "app.json：navigationBarBackgroundColor",
  `${appJson.window?.navigationBarBackgroundColor}（应为 ${T["--nav-bg"]}）`
);
report(
  tsMatch?.[1]?.toLowerCase() === T["--nav-bg"],
  "app.ts：wx.setNavigationBarColor",
  `${tsMatch?.[1] ?? "未找到"}（应为 ${T["--nav-bg"]}）`
);

console.log("\n═══ 四、头部紫的明度余量 ═══\n");

/*
 * 头部紫可以往浅里调到什么程度，还能让副标题（9.5-12px）读得清？
 * 逐档提亮明度算一遍，把「还能改多少」变成具体数字，
 * 而不是等改完才发现不达标。
 */
const heroLuminance = relativeLuminance(
  [1, 3, 5].map((i) => Number.parseInt(T["--hero-from"].slice(i, i + 2), 16))
);
const maxWhite = 1.05 / (4.5 - 0.05) - 0.05; // 使白字恰好 4.5:1 的背景亮度上限
const headroom = maxWhite / heroLuminance;
console.log(
  `  当前头部紫亮度 ${heroLuminance.toFixed(4)}；白字 4.5:1 允许的背景亮度上限 ` +
    `${maxWhite.toFixed(4)}（可再亮 ${headroom.toFixed(2)} 倍，约 ` +
    `${(Math.round((headroom ** (1 / 2.4) - 1) * 100))}% 明度）`
);
notes.push(
  `头部紫再提亮约 ${(Math.round((headroom ** (1 / 2.4) - 1) * 100))}% 就会让纯白字跌破 4.5:1`
);

/* ---------------------------------------------------------------- */
/* 结果                                                              */
/* ---------------------------------------------------------------- */

console.log("\n──────────────────────────────────────────────");
if (failures.length > 0) {
  console.log(`  ✗ ${failures.length} 项不达标：`);
  for (const item of failures) {
    console.log(`    · ${item}`);
  }
  console.log(
    "\n  说明：配色是设计决策，本脚本不改颜色，只负责让「改漏了」和" +
      "「看不太出来但已经不合规」立刻可见。"
  );
} else {
  console.log("  配色体检通过：紫色色阶、头部文字、三处副本一致。");
}
for (const note of notes) {
  console.log(`  注：${note}`);
}

process.exitCode = failures.length > 0 ? 1 : 0;
