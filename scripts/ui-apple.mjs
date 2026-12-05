#!/usr/bin/env node
/**
 * 生成「苹果风格」的 UI 方向稿。
 *
 * ## 为什么重做
 *
 * 前一版 `ui-directions.mjs` 的三个方向（温润可信 / 学院权威 / 现代信息）都被
 * 否掉了。回头看，它们的共同错误是都在**做品牌个性**：赤陶橙、深紫宋体、深青绿，
 * 每个方向都有一套强烈的色彩身份。
 *
 * 而苹果风格恰恰是**去品牌化**的 —— 它靠这些取胜：
 *   - 近乎无彩的色板（大面积灰阶），彩色只留给「可交互」和「状态」
 *   - 极大的字阶对比（34px 大标题 vs 13px 脚注），靠字号和字重建立层级，
 *     而不是靠颜色和装饰
 *   - 极细的 hairline 分隔线，不用阴影堆卡片
 *   - 大量留白，宁可少放信息也不挤
 *
 * 所以这一版把「品牌色」压到几乎为零，先把苹果的骨架搭对。
 *
 * ## 色值来源
 *
 * 用的是 iOS 系统色（systemBackground / secondarySystemBackground /
 * label / secondaryLabel / separator / systemBlue / systemGreen）的真实数值，
 * 不是凭感觉调的。深浅两套各一份 —— 深色模式是苹果风格最容易被认出的一面，
 * 也是检验这套灰阶是否真的自洽的最好方式：如果浅色稿只是「白底灰字」，
 * 深色稿会立刻暴露它没有真正的层级系统。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outRoot = path.join(repoRoot, "frontend-qa", "apple");
mkdirSync(outRoot, { recursive: true });

const CONTENT = {
  brand: "宝贝回家",
  sub: "清华大学 · 水木书院",
  title: "失物招领",
  landmarks: ["二校门", "一教", "六教", "图书馆", "紫荆操场", "桃李园"],
  items: [
    {
      type: "寻物",
      category: "证件卡片",
      status: "寻找中",
      title: "丢失一张校园卡",
      desc: "卡面姓名王同学，昨晚在六教自习后不见的，可能落在 A 区三楼教室。",
      location: "六教",
      time: "今天 08:20"
    },
    {
      type: "招领",
      category: "数码电子",
      status: "待认领",
      title: "捡到一副白色蓝牙耳机",
      desc: "充电盒有轻微划痕，在图书馆二层自习区靠窗的位置捡到。",
      location: "图书馆",
      time: "昨天 21:05"
    }
  ]
};

/** iOS 系统色。light / dark 两套，语义名与苹果一致。 */
const IO = {
  light: {
    bg: "#f2f2f7",
    card: "#ffffff",
    fill: "#e9e9ee",
    fillStrong: "#e3e3e8",
    label: "#000000",
    label2: "rgba(60,60,67,.60)",
    label3: "rgba(60,60,67,.30)",
    sep: "rgba(60,60,67,.29)",
    blue: "#007aff",
    green: "#34c759",
    orange: "#ff9500",
    scheme: "light"
  },
  dark: {
    bg: "#000000",
    card: "#1c1c1e",
    fill: "#2c2c2e",
    fillStrong: "#3a3a3c",
    label: "#ffffff",
    label2: "rgba(235,235,245,.60)",
    label3: "rgba(235,235,245,.30)",
    sep: "rgba(84,84,88,.65)",
    blue: "#0a84ff",
    green: "#30d158",
    orange: "#ff9f0a",
    scheme: "dark"
  }
};

/**
 * 三个变体，差别在**信息组织方式**，不是颜色 —— 颜色已由 iOS 系统色锁定。
 * 这样用户挑的是结构，而结构才是真正会影响日常使用的东西。
 */
const VARIANTS = {
  grouped: {
    name: "分组列表",
    note:
      "iOS 设置页的组织方式：大标题 → 圆角分组卡片 → 组内 hairline 分隔。<br>" +
      "信息量大但极整齐，扫读最快。适合「列表 + 筛选」这类主界面。"
  },
  inset: {
    name: "缩进卡片",
    note:
      "信息类 App 的常见做法：每张卡是独立对象、独立圆角与间距，字段带标签。<br>" +
      "单条信息更清楚，但一屏能看到的条数比 grouped 少。"
  },
  plain: {
    name: "通栏极简",
    note:
      "最克制的一种：无卡片、无圆角，只有 hairline 分隔与大量留白。<br>" +
      "最像原生，但需要内容本身足够干净，否则会显得空。"
  }
};

function chip(text, kind, io) {
  const map = {
    blue: `background:${io.blue}1a;color:${io.blue};`,
    green: `background:${io.green}1f;color:${io.green};`,
    orange: `background:${io.orange}1f;color:${io.orange};`,
    gray: `background:${io.fill};color:${io.label2};`
  };
  return `<span class="chip" style="${map[kind]}">${text}</span>`;
}

function typeChip(item, io) {
  return item.type === "寻物" ? chip(item.type, "blue", io) : chip(item.type, "green", io);
}

function statusChip(item, io) {
  return item.status === "寻找中" ? chip(item.status, "orange", io) : chip(item.status, "green", io);
}

/** 分组列表：组内用 hairline，不用卡片内边距撑开。 */
function rowGrouped(item, io, last) {
  return `
    <div class="row${last ? " row--last" : ""}">
      <div class="row__head">
        ${typeChip(item, io)}${statusChip(item, io)}
        <span class="row__cat">${item.category}</span>
      </div>
      <div class="row__title">${item.title}</div>
      <div class="row__desc">${item.desc}</div>
      <div class="row__meta">
        <span class="row__loc">${item.location}</span>
        <span class="row__sep">·</span>${item.time}
      </div>
    </div>`;
}

function cardInset(item, io) {
  return `
    <div class="icard">
      <div class="icard__head">
        ${typeChip(item, io)}${statusChip(item, io)}
      </div>
      <div class="icard__title">${item.title}</div>
      <div class="icard__desc">${item.desc}</div>
      <div class="icard__fields">
        <div class="field"><span class="field__k">地点</span><span class="field__v">${item.location}</span></div>
        <div class="field"><span class="field__k">时间</span><span class="field__v">${item.time}</span></div>
        <div class="field"><span class="field__k">分类</span><span class="field__v">${item.category}</span></div>
      </div>
    </div>`;
}

function rowPlain(item, io, last) {
  return `
    <div class="prow${last ? " prow--last" : ""}">
      <div class="prow__title">${item.title}</div>
      <div class="prow__desc">${item.desc}</div>
      <div class="prow__meta">
        ${typeChip(item, io)}
        <span class="prow__loc">${item.location}</span>
        <span class="row__sep">·</span>${item.time}
        <span class="prow__chev">›</span>
      </div>
    </div>`;
}

function searchBox(io) {
  return `
    <div class="search">
      <span class="search__icon">􀊫</span>
      <span class="search__ph">搜索物品、地点或关键词</span>
    </div>`;
}

function chips(io, activeIndex) {
  return `<div class="chips">${CONTENT.landmarks
    .map(
      (l, i) =>
        `<span class="chip chip--lg" style="${
          i === activeIndex
            ? `background:${io.blue};color:#fff;`
            : `background:${io.fill};color:${io.label};`
        }">${l}</span>`
    )
    .join("")}</div>`;
}

function html(variant, mode) {
  const io = IO[mode];
  const v = VARIANTS[variant];
  const isGrouped = variant === "grouped";
  const isPlain = variant === "plain";

  const listBody = isGrouped
    ? `<div class="group">${CONTENT.items
        .map((it, i) => rowGrouped(it, io, i === CONTENT.items.length - 1))
        .join("")}</div>`
    : isPlain
      ? `<div class="plist">${CONTENT.items
          .map((it, i) => rowPlain(it, io, i === CONTENT.items.length - 1))
          .join("")}</div>`
      : `<div class="ilist">${CONTENT.items.map((it) => cardInset(it, io)).join("")}</div>`;

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=375,initial-scale=1">
<meta name="color-scheme" content="${io.scheme}">
<title>${v.name} · ${mode === "dark" ? "深色" : "浅色"}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 375px; }
  body {
    background: ${io.bg};
    color: ${io.label};
    -webkit-font-smoothing: antialiased;
    padding-bottom: 90px;
    /* iOS 字体栈。中文回落到苹方；Windows 上是微软雅黑，
       所以本机截图的中文字形与 iPhone 不会完全一致 —— 字重和字号关系是对的。 */
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text",
      "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  }

  /* 方向标签：只有截图需要。 */
  .dir-label {
    background: #1b1b20; color: #fff;
    font-size: 12px; font-weight: 600; letter-spacing: .06em;
    padding: 7px 20px;
  }

  /* ---- 大标题（iOS Large Title，34pt 收紧字距）---- */
  .nav {
    padding: ${isPlain ? "18px 20px 0" : "16px 20px 0"};
    background: ${isPlain ? io.bg : io.bg};
  }
  .nav__brand {
    display: flex; align-items: center; gap: 9px;
    padding-bottom: 14px;
  }
  .nav__mark {
    width: 30px; height: 30px; border-radius: 8px;
    background: ${io.blue}; color: #fff;
    display: flex; align-items: center; justify-content: center;
    font-size: 15px; font-weight: 600; flex: none;
  }
  .nav__name { font-size: 15px; font-weight: 600; letter-spacing: -0.01em; }
  .nav__sub { font-size: 12px; color: ${io.label2}; margin-top: 1px; }
  .nav__title {
    font-size: 34px; font-weight: 700; letter-spacing: -0.022em;
    line-height: 1.12;
    padding-top: 4px;
  }
  ${isPlain ? `.nav__title { padding-top: 12px; }` : ""}

  /* ---- 搜索框（iOS search field：填充色、无边框、无阴影）---- */
  .search {
    display: flex; align-items: center; gap: 7px;
    margin: 14px 20px 0;
    background: ${io.fill};
    border-radius: 10px;
    padding: 8px 10px;
  }
  .search__icon { color: ${io.label3}; font-size: 14px; }
  .search__ph { color: ${io.label3}; font-size: 17px; }

  /* ---- chips（胶囊）。放在「清华地点」标签之下，与 iOS 的「标签在上、内容在下」
     一致；两者由同一个 .sec 容器负责间距，避免出现两个各自带 margin 的容器
     叠在一起（第一版就因此产生了标签掉到 chips 下面的错位）。 ---- */
  .chips {
    display: flex; flex-wrap: wrap; gap: 8px;
  }
  .chip {
    font-size: 13px; font-weight: 590; line-height: 1;
    padding: 6px 10px; border-radius: 999px;
    letter-spacing: -0.005em;
  }
  .chip--lg { font-size: 15px; padding: 9px 14px; font-weight: 500; }

  /* ---- 分组列表 ---- */
  .sec {
    padding: 0 20px;
    margin-top: 22px;
  }
  .sec__label {
    font-size: 13px; font-weight: 400; color: ${io.label2};
    padding: 0 0 7px 0;
    letter-spacing: -0.005em;
  }
  .group {
    background: ${io.card};
    border-radius: 12px;
    overflow: hidden;
  }
  .row {
    padding: 13px 16px;
    border-bottom: 0.5px solid ${io.sep};
  }
  .row--last { border-bottom: 0; }
  .row__head { display: flex; align-items: center; gap: 6px; }
  .row__cat { font-size: 13px; color: ${io.label2}; }
  .row__title {
    font-size: 17px; font-weight: 590; letter-spacing: -0.014em;
    margin-top: 7px; line-height: 1.3;
  }
  .row__desc {
    font-size: 15px; color: ${io.label2}; line-height: 1.42;
    margin-top: 3px;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .row__meta {
    font-size: 13px; color: ${io.label2};
    margin-top: 8px; display: flex; align-items: center; gap: 5px;
  }
  .row__loc { color: ${io.blue}; font-weight: 500; }
  .row__sep { color: ${io.label3}; }

  /* ---- 缩进卡片 ---- */
  .ilist { display: flex; flex-direction: column; gap: 12px; }
  .icard {
    background: ${io.card};
    border-radius: 14px;
    padding: 14px 16px 4px;
  }
  .icard__head { display: flex; gap: 6px; }
  .icard__title {
    font-size: 18px; font-weight: 600; letter-spacing: -0.016em;
    margin-top: 9px; line-height: 1.28;
  }
  .icard__desc {
    font-size: 15px; color: ${io.label2}; line-height: 1.42; margin-top: 4px;
  }
  .icard__fields { margin-top: 10px; }
  .field {
    display: flex; align-items: center; justify-content: space-between;
    padding: 9px 0;
    border-top: 0.5px solid ${io.sep};
    font-size: 15px;
  }
  .field__k { color: ${io.label2}; }
  .field__v { color: ${io.label}; font-weight: 500; }

  /* ---- 通栏极简 ---- */
  .plist { background: ${io.card}; border-radius: 0; }
  .prow {
    padding: 16px 20px;
    border-bottom: 0.5px solid ${io.sep};
  }
  .prow--last { border-bottom: 0; }
  .prow__title {
    font-size: 17px; font-weight: 590; letter-spacing: -0.014em;
  }
  .prow__desc {
    font-size: 15px; color: ${io.label2}; line-height: 1.42; margin-top: 3px;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .prow__meta {
    display: flex; align-items: center; gap: 6px;
    margin-top: 9px; font-size: 13px; color: ${io.label2};
  }
  .prow__loc { color: ${io.blue}; font-weight: 500; }
  .prow__chev { margin-left: auto; color: ${io.label3}; font-size: 17px; }

  /* ---- 底部标签栏（毛玻璃）---- */
  .tabbar {
    position: fixed; left: 0; right: 0; bottom: 0; width: 375px;
    display: flex; padding: 7px 0 calc(7px + env(safe-area-inset-bottom));
    background: ${mode === "dark" ? "rgba(28,28,30,.82)" : "rgba(249,249,249,.82)"};
    backdrop-filter: blur(20px);
    border-top: 0.5px solid ${io.sep};
  }
  .tab {
    flex: 1; text-align: center;
    font-size: 10px; font-weight: 500; letter-spacing: 0.006em;
    color: ${io.label2};
  }
  .tab__glyph { display: block; font-size: 19px; margin-bottom: 2px; }
  .tab--on { color: ${io.blue}; }
</style></head>
<body>
  <div class="dir-label">${v.name} · ${mode === "dark" ? "深色模式" : "浅色模式"} · iOS 系统色</div>

  <div class="nav">
    <div class="nav__brand">
      <div class="nav__mark">水</div>
      <div>
        <div class="nav__name">${CONTENT.brand}</div>
        <div class="nav__sub">${CONTENT.sub}</div>
      </div>
    </div>
    <div class="nav__title">${CONTENT.title}</div>
  </div>

  ${searchBox(io)}

  <div class="sec">
    <div class="sec__label">清华地点</div>
    ${chips(io, 2)}
  </div>

  <div class="sec" style="margin-top:18px">
    <div class="sec__label">最新信息</div>
    ${listBody}
  </div>

  <nav class="tabbar">
    <div class="tab tab--on"><span class="tab__glyph">􀎞</span>检索</div>
    <div class="tab"><span class="tab__glyph">􀐅</span>发布</div>
    <div class="tab"><span class="tab__glyph">􀉪</span>我的</div>
  </nav>
</body></html>`;
}

let n = 0;
for (const variant of Object.keys(VARIANTS)) {
  for (const mode of ["light", "dark"]) {
    const file = path.join(outRoot, `ai-${variant}-${mode}.html`);
    writeFileSync(file, html(variant, mode), "utf8");
    n += 1;
  }
}
console.log(`  ✓ 生成 ${n} 个稿子（3 变体 × 浅/深）→ frontend-qa/apple/`);

const readme = [
  "# 苹果风格方向稿",
  "",
  "由 `scripts/ui-apple.mjs` 生成，`scripts/ui-apple-shot.py` 截图。",
  "",
  "## 为什么重做",
  "",
  "前一版三个方向（温润可信 / 学院权威 / 现代信息）的共同错误是**都在做品牌个性**：",
  "赤陶橙、深紫宋体、深青绿。而苹果风格恰恰是去品牌化的 —— 它靠无彩色板、极大的",
  "字阶对比、hairline 分隔线和留白建立层级，彩色只留给「可交互」与「状态」。",
  "",
  "## 色值来源",
  "",
  "使用 iOS 系统色的真实数值，不是凭感觉调的：",
  "",
  "| 语义 | 浅色 | 深色 |",
  "| --- | --- | --- |",
  "| `systemBackground` | `#f2f2f7` | `#000000` |",
  "| 卡片背景 | `#ffffff` | `#1c1c1e` |",
  "| 填充（搜索框/chips） | `#e9e9ee` | `#2c2c2e` |",
  "| `label` | `#000000` | `#ffffff` |",
  "| `secondaryLabel` | `rgba(60,60,67,.60)` | `rgba(235,235,245,.60)` |",
  "| `tertiaryLabel` | `rgba(60,60,67,.30)` | `rgba(235,235,245,.30)` |",
  "| `separator` | `rgba(60,60,67,.29)` | `rgba(84,84,88,.65)` |",
  "| `systemBlue` | `#007aff` | `#0a84ff` |",
  "| `systemGreen` | `#34c759` | `#30d158` |",
  "| `systemOrange` | `#ff9500` | `#ff9f0a` |",
  "",
  "## 三个变体的区别在**信息组织**，不在配色",
  "",
  "| 变体 | 组织方式 | 代价 |",
  "| --- | --- | --- |",
  "| `grouped` 分组列表 | 大标题 + 圆角分组 + 组内 hairline | 一屏信息最多，但单条不够突出 |",
  "| `inset` 缩进卡片 | 每条一卡，字段带标签 | 单条最清楚，一屏条数少 |",
  "| `plain` 通栏极简 | 无卡片无圆角，全宽 + hairline | 最像原生，但内容不干净时会显空 |",
  "",
  "## 关键排版参数",
  "",
  "- 大标题 34px / 700 / `letter-spacing: -0.022em`",
  "- 条目标题 17-18px / 590 / `-0.014em`",
  "- 正文 15px，次要文字 `secondaryLabel`",
  "- 脚注 13px，标签栏 10px",
  "- 分隔线 `0.5px`（真机上是物理 1px）",
  "- 圆角：分组 12px、卡片 14px、chips 全圆",
  "",
  "## 已知限制",
  "",
  "- 本机是 Windows，中文回落到微软雅黑，**字形与 iPhone 上的苹方不同**；",
  "  字号/字重/字距关系是对的，但观感会有差异。真机验收必须用真机。",
  "- 稿子里的 SF Symbols 图标（`􀊫` 等）在 Windows 上显示为方块，属预期；",
  "  真实实现要用小程序的图标方案，不是字体图标。",
  "- 深色模式需要 `app.json` 的 `darkmode: true` + 主题文件，**当前项目未开启**，",
  "  所以深色稿是「如果要支持」的形态。",
  ""
].join("\n");
writeFileSync(path.join(outRoot, "README.md"), readme, "utf8");
console.log("  ✓ 说明 → frontend-qa/apple/README.md");
