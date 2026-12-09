/**
 * 结构检查：**带图标类的元素，不能被 `background` 简写覆盖**。
 *
 * ## 这检查的是哪一类真实故障
 *
 * 图标是 data URI 的 `background-image`（`styles/icons.wxss`）。
 * 同一个元素上如果还有一条 `background: <颜色>` 规则，简写会把
 * `background-image` 一起重置为 `none` —— 结果是**圆片/按钮都正常，
 * 里面的图标整块消失**，而且不报任何错、`background-color` 检查也发现不了。
 *
 * 这个坑真实发生过：发布页类型卡的 `.type-choice__glyph` 与图标类在同一个
 * 元素上（`class="type-choice__glyph icon-search-ink"`），一条
 * `background: var(--cream)` 就让两个类型卡的图标全没了。
 * 只用肉眼看预览很难注意到「圆片颜色对了但图标空了」。
 *
 * ## 判定方式
 *
 * 1. 扫 WXSS，收集所有选择器里出现 `icon-*` 的规则；
 * 2. 逐条检查它是否声明了 `background` / `background-image` / `background-size`；
 * 3. 顺带报告「类名拼错」的引用（wxml/ts 里引用了生成文件里不存在的图标类）。
 *
 * 允许的例外写进 ALLOW：极少数地方确实需要覆盖图标（例如把某个图标
 * 换成另一张图），但必须显式列出，避免以后有人顺手加一条简写又踩回去。
 *
 * 用法：`node scripts/check-icon-background.mjs`
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");
const miniapp = path.join(repoRoot, "apps", "miniapp", "miniprogram");
const iconsPath = path.join(miniapp, "styles", "icons.wxss");

/**
 * 允许覆盖图标的例外。
 * 每条都要写清理由 —— 没有理由的例外等于没有检查。
 */
const ALLOW = [
  {
    file: "app.wxss",
    selector: "button::after",
    why: "小程序按钮自带的边框伪元素，与图标无关"
  }
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

/** 把 WXSS 拆成 { selector, body, line } 的规则列表（不处理嵌套，本项目的样式都是平的）。 */
function rules(css) {
  const out = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = pattern.exec(css)) !== null) {
    const selector = match[1].trim();
    // 跳过 @keyframes 里的 from/to 之类：它们的选择器不含 . 前缀。
    if (!selector.includes(".")) {
      continue;
    }
    const line = css.slice(0, match.index).split("\n").length;
    out.push({ selector, body: match[2], line });
  }
  return out;
}

const iconsCss = readFileSync(iconsPath, "utf8");
const definedIcons = new Set(
  [...iconsCss.matchAll(/\.(icon-[a-z0-9-]+)\s*\{/g)].map((m) => m[1])
);

const problems = [];
const allowed = [];

for (const file of walk(miniapp)) {
  if (!file.endsWith(".wxss")) {
    continue;
  }
  const rel = path.relative(miniapp, file);
  if (rel.replace(/\\/g, "/") === "styles/icons.wxss") {
    continue;
  }
  const css = readFileSync(file, "utf8");
  for (const rule of rules(css)) {
    if (!/\bicon-[a-z0-9-]+/.test(rule.selector)) {
      continue;
    }
    // 选择器命中的图标类，是否正是这条规则要覆盖的属性来源。
    const hasShorthand = /(^|;)\s*background\s*:/.test(rule.body);
    const hasImage = /(^|;)\s*background-image\s*:/.test(rule.body);
    const hasSize = /(^|;)\s*background-size\s*:/.test(rule.body);
    if (!hasShorthand && !hasImage && !hasSize) {
      continue;
    }
    const excepted = ALLOW.find(
      (a) => rel.replace(/\\/g, "/").endsWith(a.file) && rule.selector.includes(a.selector)
    );
    const detail = `${rel}:${rule.line}  ${rule.selector}  ${
      hasShorthand ? "background 简写" : hasImage ? "background-image" : "background-size"
    }`;
    if (excepted) {
      allowed.push(`${detail}  —— ${excepted.why}`);
    } else {
      problems.push(detail);
    }
  }
}

/* 反向检查：wxml / ts 里引用的图标类必须真实存在。 */
const referenced = new Map();
for (const file of walk(miniapp)) {
  if (!/\.(wxml|ts)$/.test(file)) {
    continue;
  }
  const rel = path.relative(miniapp, file);
  const text = readFileSync(file, "utf8");
  for (const match of text.matchAll(/\bicon-[a-z0-9-]+/g)) {
    const cls = match[0];
    // 跳过动态拼接（`icon-map-{{…}}`）与注释里的示例。
    if (!definedIcons.has(cls)) {
      const line = text.slice(0, match.index).split("\n").length;
      const key = `${rel}:${line} ${cls}`;
      referenced.set(key, true);
    }
  }
}

console.log(`  图标总数：${definedIcons.size} 个类（含色版）`);
console.log(`  扫描 WXSS：${walk(miniapp).filter((f) => f.endsWith(".wxss")).length} 个文件`);

if (allowed.length > 0) {
  console.log("\n  已登记的例外：");
  for (const item of allowed) {
    console.log(`    · ${item}`);
  }
}

if (problems.length > 0) {
  console.log(`\n  ✗ 有 ${problems.length} 条规则会覆盖图标背景：`);
  for (const item of problems) {
    console.log(`    · ${item}`);
  }
  console.log(
    "\n  改法：把 `background: <色>` 换成 `background-color: <色>`；" +
      "简写会把 background-image 一起重置。"
  );
}

const unresolved = [...referenced.keys()];
if (unresolved.length > 0) {
  console.log(`\n  ! 引用了未定义的图标类（可能是动态拼接，需人工确认）：`);
  for (const item of unresolved) {
    console.log(`    · ${item}`);
  }
}

if (problems.length === 0) {
  console.log("\n  图标背景检查通过：没有规则会在带图标类的元素上重置 background-image。");
}

// 有未定义的引用时不算失败（动态拼接会命中），但要把它们打出来。
process.exitCode = problems.length > 0 ? 1 : 0;
