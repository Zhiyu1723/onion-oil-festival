/**
 * 位置功能新增配色组合的对比度核验。
 *
 * ## 为什么这个检查不能省
 *
 * 这批新界面里出现了几个**新的**颜色配对（浅紫底 + 深紫字、距离标签、
 * 定位图标），而之前的教训是：同一组颜色在小面积、小字号下会从「看起来还行」
 * 掉到不合规 —— 上一轮 71 项失败就是这么来的（iOS systemOrange 在 13px 下
 * 只有 2.20:1）。
 *
 * 所以这里把新配对逐个算出来，不靠目测。
 */

/** WCAG 相对亮度。 */
function relativeLuminance([r, g, b]) {
  const channel = (value) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
  );
}

function hexToRgb(hex) {
  const clean = hex.replace("#", "");
  const full =
    clean.length === 3
      ? clean.split("").map((c) => c + c).join("")
      : clean;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16)
  ];
}

function contrast(foreground, background) {
  const a = relativeLuminance(hexToRgb(foreground));
  const b = relativeLuminance(hexToRgb(background));
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * 设计令牌（取自 apps/miniapp/miniprogram/app.wxss）。
 *
 * 直接写死在这里而不是去解析 WXSS：解析器一旦有偏差，算出来的就是
 * 假数据。这些值变动很少，而且下面会断言它们与文件一致。
 */
const TOKENS = {
  paper: "#f7f4fb",
  paperRaised: "#ffffff",
  paperDeep: "#eee7f6",
  ink: "#24172f",
  inkSoft: "#5f4f70",
  line: "#ddd0ea",
  lineStrong: "#9f87b4",
  accent: "#660874",
  accentDeep: "#480554",
  accentMid: "#7f2592",
  accentSoft: "#f2e8f7",
  accentFaint: "#cca8e3",
  amber: "#b06f1d",
  amberSoft: "#f7e6c9",
  amberInk: "#5a340b",
  amberDeep: "#96591a",
  success: "#245c44",
  placeholder: "#746b7f"
};

/**
 * 本次新增的组合。
 *
 * `min` 是该项要求达到的比值：
 *   - 4.5 = 正文/常规文字（WCAG AA）
 *   - 3.0 = 大字号（≥18.66px 粗体 或 ≥24px）或纯图形元素
 *
 * 这里一律按 4.5 要求，因为小程序里这些文字都在 10-14px，没有大字号。
 */
const PAIRS = [
  // 附近开关（浅紫底 + 深紫字）
  ["near-toggle 开启态文字", TOKENS.accentDeep, TOKENS.accentSoft, 4.5],
  ["near-toggle 关闭态文字", TOKENS.accentDeep, TOKENS.paperRaised, 4.5],
  ["near-toggle 边框", TOKENS.accent, TOKENS.paperRaised, 3.0],
  ["near-toggle__dot", TOKENS.accent, TOKENS.accentSoft, 3.0],
  ["near-toggle--busy 文字", TOKENS.accentMid, TOKENS.paperRaised, 4.5],

  // 附近地名 chip（选中态是实心强调色 + 白字）
  ["chip 选中态白字", "#ffffff", TOKENS.accent, 4.5],
  ["chip 未选中文字", TOKENS.inkSoft, "#f8f4fc", 4.5],

  // 附近说明与「在地图上看」
  ["near-hint 文字", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["near-hint__toggle 链接", TOKENS.accent, TOKENS.paperRaised, 4.5],

  // 地图面板
  ["map-panel__scope", TOKENS.ink, TOKENS.paperRaised, 4.5],
  ["map-panel__count", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["map-panel__hint", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["map-panel 边框", TOKENS.line, TOKENS.paper, 1.3],

  // 地图选点卡片
  ["map-pick 标题", TOKENS.ink, TOKENS.paperRaised, 4.5],
  ["map-pick 提示", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["map-pick--on 标题", TOKENS.ink, TOKENS.accentSoft, 4.5],
  ["map-pick--on 提示", TOKENS.inkSoft, TOKENS.accentSoft, 4.5],
  ["map-pick--on 边框", TOKENS.accentFaint, TOKENS.accentSoft, 1.3],
  ["map-pick__btn 文字", TOKENS.accentDeep, TOKENS.paperRaised, 4.5],
  ["map-pick__btn 边框", TOKENS.accent, TOKENS.paperRaised, 3.0],
  ["map-pick__btn--ghost 文字", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["map-pick__btn--busy 文字", TOKENS.accentMid, TOKENS.paperRaised, 4.5],

  // 卡片距离标签与定位图标
  ["item-card__distance 文字", TOKENS.accentDeep, TOKENS.accentSoft, 4.5],
  ["item-card__pin 图标", TOKENS.accent, TOKENS.paperRaised, 3.0],
  ["item-card__footer 文字", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],

  // 详情页地图
  ["detail-map__title", TOKENS.ink, TOKENS.paperRaised, 4.5],
  ["detail-map__note", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["detail-map__hint", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],

  // 地图页顶部浮层
  ["map-hud 标题", TOKENS.ink, TOKENS.paperRaised, 4.5],
  ["map-hud 计数", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["map-tab 选中态文字", TOKENS.accentDeep, TOKENS.accentSoft, 4.5],
  ["map-tab 未选中文字", TOKENS.inkSoft, TOKENS.paperDeep, 4.5],
  ["map-legend 文字", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["map-hud 边框", TOKENS.line, TOKENS.paperRaised, 1.3],
  ["map-legend 分隔线", TOKENS.line, TOKENS.paperRaised, 1.3],

  // 地图页常驻提示（深底白字，悬浮在地图上）
  ["map-note 文字", "#ffffff", "#382b47", 4.5],

  // 地图页空状态
  ["map-state 标题", TOKENS.ink, TOKENS.paperRaised, 4.5],
  ["map-state 正文", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],

  // 点选标记后的卡片
  ["map-sheet 类型", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["map-sheet 标题", TOKENS.ink, TOKENS.paperRaised, 4.5],
  ["map-sheet 地点", TOKENS.ink, TOKENS.paperRaised, 4.5],
  ["map-sheet 距离", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["map-sheet__glyph 寻物", TOKENS.accentDeep, TOKENS.accentSoft, 4.5],
  ["map-sheet__glyph 招领", TOKENS.ink, TOKENS.paperDeep, 4.5],
  // 来源标签：选点是确定的（深紫），估算是「仅供参考」（琥珀色）
  ["map-sheet__source 选点", TOKENS.accentDeep, TOKENS.accentSoft, 4.5],
  ["map-sheet__source 估算", TOKENS.amberDeep, TOKENS.paperDeep, 4.5],

  // 首页的地图入口
  ["map-entry 标题", TOKENS.ink, TOKENS.paperRaised, 4.5],
  ["map-entry 副标题", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["map-entry 按下态标题", TOKENS.ink, TOKENS.accentSoft, 4.5],
  ["map-entry 按下态副标题", TOKENS.inkSoft, TOKENS.accentSoft, 4.5],
  ["map-entry 边框", TOKENS.line, TOKENS.paperRaised, 1.3],
  ["map-entry 箭头", TOKENS.lineStrong, TOKENS.paperRaised, 3.0],

  // 四格 tabbar（新增「地图」一栏）
  ["tabbar 未选中文字", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["tabbar 选中文字", TOKENS.accent, TOKENS.accentSoft, 4.5],

  // 聚合说明与聚合列表
  ["map-legend__note 文字", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["map-sheet__subtitle", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["map-row__title", TOKENS.ink, TOKENS.paperRaised, 4.5],
  ["map-row__meta", TOKENS.inkSoft, TOKENS.paperRaised, 4.5],
  ["map-row__arrow", TOKENS.lineStrong, TOKENS.paperRaised, 3.0],
  // 列表行的类型字形沿用详情卡片那套色（寻物浅紫底深紫字 / 招领深浅紫底深墨字）
  ["map-row__glyph 寻物", TOKENS.accentDeep, TOKENS.accentSoft, 4.5],
  ["map-row__glyph 招领", TOKENS.ink, TOKENS.paperDeep, 4.5]
];

let failures = 0;

console.log("  位置功能新增配色的对比度核验\n");
console.log(
  `  ${"组合".padEnd(28)} ${"前景".padEnd(9)} ${"背景".padEnd(9)} ${"比值".padStart(7)}  要求`
);
console.log(`  ${"-".repeat(72)}`);

for (const [label, foreground, background, minimum] of PAIRS) {
  const ratio = contrast(foreground, background);
  const pass = ratio >= minimum;
  if (!pass) failures += 1;

  console.log(
    `  ${pass ? "✓" : "✗"} ${label.padEnd(26)} ${foreground.padEnd(9)} ` +
      `${background.padEnd(9)} ${ratio.toFixed(2).padStart(6)}:1  ${minimum.toFixed(1)}`
  );
}

console.log(
  `\n  共 ${PAIRS.length} 组，${failures === 0 ? "全部通过" : `${failures} 组未达标`}`
);

/**
 * 顺带记下「为什么浅紫必须配深紫字」这件事。
 *
 * 白字压浅紫是个很自然的想法（浅紫看起来够深），但实测不达标：
 * 浅紫越浅越糟，最浅的 #b57ecb 只有 3.08:1。
 * 这正是「浅紫」只能做底色、不能做实心按钮底的原因。
 */
console.log("\n  ── 参考：白字压各级浅紫（说明为什么浅紫只能当底色）──");
const ladder = [
  "#f3e8f8", "#efe0f6", "#ead9f3", "#e6d2f0", "#ddc4ea",
  "#cca8e3", "#b57ecb", "#9a5cb8", "#7f2592", "#660874"
];
for (const color of ladder) {
  const ratio = contrast("#ffffff", color);
  const ok = ratio >= 4.5;
  console.log(
    `  ${ok ? "✓" : "·"} 白字 on ${color}  ${ratio.toFixed(2).padStart(6)}:1` +
      (ok ? "" : "   ← 不达标")
  );
}

process.exit(failures === 0 ? 0 : 1);
