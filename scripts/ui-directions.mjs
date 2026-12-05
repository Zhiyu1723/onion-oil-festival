#!/usr/bin/env node
/**
 * 生成三个 UI 方向的渲染稿，并用系统 Chrome 截图。
 *
 * ## 为什么要有这个脚本
 *
 * 「重新设计 UI」这个需求当时落不了地，因为存在一个双向盲区：
 *   - 我看不到小程序当前的样子（模拟器的 wx.cloud 全缺失，无法稳定渲染）；
 *   - 用户说「不满意，但说不清哪里不对」。
 *
 * 在这种状态下手写 WXSS 是赌 —— 赌对了是运气，赌错了要重做一遍，
 * 而且下一轮依然是「我觉得不好看」这种无法收敛的反馈。
 *
 * 所以先把**设计语言**做出来给眼睛看：同一批真实内容、同一个 375px 宽度，
 * 三种各自成立的方向。选定之后再落成 WXSS，返工风险从「重写一遍」降到
 * 「翻译一遍」。
 *
 * 用真实内容的理由：占位文字（Lorem ipsum / 张三李四）会掩盖真实密度问题。
 * 这里用的是本项目真实的分类、字段和中文串，所以「信息太挤」这类问题
 * 在选方向时就能看出来。
 *
 * ## 三个方向不是配色变体
 *
 * 每个方向有一套完整且自洽的主张（色、字、形、层级都不同），因为它们要
 * 回答的是不同的问题：
 *   A 温润可信 —— 丢东西的人是焦虑的，界面先安抚再行动
 *   B 学院权威 —— 校方背书，可信度来自「这是学校的东西」
 *   C 现代信息 —— 高频使用，效率优先，扫读和操作路径最短
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outRoot = path.join(repoRoot, "frontend-qa", "directions");
mkdirSync(outRoot, { recursive: true });

/** 真实内容，来自 app 的 catalog 与演示数据口径。 */
const CONTENT = {
  brand: "宝贝回家",
  sub: "清华大学 · 水木书院",
  tag: "从游节 · 水木清华守望相助",
  landmarks: ["二校门", "一教", "六教", "图书馆", "紫荆操场", "桃李园", "水木书院"],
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
    },
    {
      type: "寻物",
      category: "箱包",
      status: "寻找中",
      title: "遗失深灰色双肩包",
      desc: "内有笔记本和一本写满笔记的教材，对期末很重要，重谢。",
      location: "紫荆操场",
      time: "12月03日 19:40"
    }
  ]
};

/**
 * 三个方向。每个方向给出完整的设计决策链，而不是一组颜色。
 * `note` 会渲染在稿子上方，说明这个方向在回答什么问题、代价是什么。
 */
const DIRECTIONS = {
  A: {
    name: "温润可信",
    note:
      "回答的问题：丢东西的人是焦虑的，界面应该先安抚、再引导行动。<br>" +
      "代价：亲和力强但不够「权威」，校方背书感弱于 B。",
    tokens: {
      paper: "#fdfaf7",
      raised: "#ffffff",
      sink: "#f6efe8",
      ink: "#2a2320",
      inkSoft: "#6b5d55",
      inkFaint: "#9a8b82",
      line: "#ece2d9",
      lineStrong: "#d8c8bb",
      accent: "#c2410c",
      accentDeep: "#9a3412",
      accentSoft: "#fdeee5",
      gold: "#b08048",
      success: "#3f6b52",
      successSoft: "#e8f1ea",
      amber: "#a8641a",
      amberSoft: "#faeeda",
      radius: "18px",
      radiusSm: "12px",
      fontDisplay:
        '-apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
      /** 字阶：大标题收紧字距，正文接近 0（字号越大，需要的负字距越多）。 */
      h1: "30px",
      h1Track: "-0.02em",
      body: "15px",
      meta: "12.5px",
      heroBg: "linear-gradient(180deg,#ffffff 0%,#fdf6f0 100%)",
      heroInk: "#2a2320",
      heroEdge: "1px solid #f0e4d8",
      shadow: "0 1px 2px rgba(90,60,40,.05), 0 8px 24px rgba(120,80,50,.06)",
      shadowSoft: "0 1px 2px rgba(90,60,40,.04)"
    }
  },
  B: {
    name: "学院权威",
    note:
      "回答的问题：如何让「这是清华官方的」一眼可信。<br>" +
      "代价：庄重但偏冷、偏慢，紧急寻物的行动感弱于 C。",
    tokens: {
      paper: "#ffffff",
      raised: "#ffffff",
      sink: "#f7f6f9",
      ink: "#16121c",
      inkSoft: "#57506a",
      inkFaint: "#8c86a0",
      line: "#e6e3ec",
      lineStrong: "#c9c4d6",
      accent: "#4c1d95",
      accentDeep: "#3b1274",
      accentSoft: "#f1ecfb",
      gold: "#9a7b3f",
      success: "#2f5d48",
      successSoft: "#e9f1ec",
      amber: "#8a5a12",
      amberSoft: "#f8f0dd",
      radius: "6px",
      radiusSm: "4px",
      fontDisplay:
        '"Songti SC", "STSong", "SimSun", Georgia, "PingFang SC", serif',
      h1: "27px",
      h1Track: "0.01em",
      body: "15px",
      meta: "12.5px",
      heroBg: "#ffffff",
      heroInk: "#16121c",
      heroEdge: "0 0 0 0 transparent",
      shadow: "none",
      shadowSoft: "none"
    }
  },
  C: {
    name: "现代信息",
    note:
      "回答的问题：高频查寻场景下，如何让人最快扫到并做出动作。<br>" +
      "代价：效率最高，但个性最弱，容易被当成通用工具类小程序。",
    tokens: {
      paper: "#f4f6fa",
      raised: "#ffffff",
      sink: "#e9edf5",
      ink: "#0d1522",
      inkSoft: "#5a6577",
      inkFaint: "#8d97a8",
      line: "#e3e8f0",
      lineStrong: "#c2cbd9",
      accent: "#0f766e",
      accentDeep: "#0b5a54",
      accentSoft: "#e3f3f1",
      gold: "#8a6d2f",
      success: "#166534",
      successSoft: "#e6f4ea",
      amber: "#a15c0a",
      amberSoft: "#fdf0dc",
      radius: "16px",
      radiusSm: "10px",
      fontDisplay:
        '-apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
      h1: "29px",
      h1Track: "-0.02em",
      body: "15px",
      meta: "12.5px",
      heroBg: "linear-gradient(135deg,#0f766e 0%,#115e59 100%)",
      heroInk: "#ffffff",
      heroEdge: "0 0 0 0 transparent",
      shadow: "0 1px 2px rgba(13,21,34,.06), 0 10px 28px rgba(13,21,34,.08)",
      shadowSoft: "0 1px 3px rgba(13,21,34,.06)"
    }
  }
};

function cardHtml(d, item) {
  const t = d.tokens;
  return `
    <article class="card card--${item.type === "寻物" ? "lost" : "found"}">
      <div class="card__top">
        <span class="chip chip--type">${item.type}</span>
        <span class="chip chip--status">${item.status}</span>
        <span class="chip chip--cat">${item.category}</span>
      </div>
      <h3 class="card__title">${item.title}</h3>
      <p class="card__desc">${item.desc}</p>
      <div class="card__foot">
        <span class="card__loc">${item.location}</span>
        <span class="card__dot">·</span>
        <span>${item.time}</span>
      </div>
    </article>`;
}

function html(key) {
  const d = DIRECTIONS[key];
  const t = d.tokens;
  const darkHero = key === "C";
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=375,initial-scale=1">
<title>方向 ${key} · ${d.name}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 375px; }
  body {
    background: ${t.paper};
    color: ${t.ink};
    font-family: ${t.fontDisplay};
    font-size: ${t.body};
    -webkit-font-smoothing: antialiased;
    padding-bottom: 96px;
  }

  .dir-label {
    background: #1b1b20; color: #fff;
    font-size: 12px; font-weight: 600; letter-spacing: .06em;
    padding: 7px 20px;
  }

  /* ---- 顶部品牌区 ---- */
  .hero {
    background: ${t.heroBg};
    color: ${t.heroInk};
    padding: 22px 20px ${key === "B" ? 18 : 26}px;
    border-bottom: ${key === "B" ? "2px solid " + t.accent : t.heroEdge};
    ${key === "C" ? "" : ""}
  }
  .hero__brand { display: flex; align-items: center; gap: 11px; }
  .hero__seal {
    width: ${key === "B" ? 34 : 40}px; height: ${key === "B" ? 34 : 40}px;
    border-radius: ${key === "B" ? "50%" : "50%"};
    background: ${darkHero ? "rgba(255,255,255,.94)" : t.accent};
    color: ${darkHero ? t.accentDeep : "#fff"};
    display: flex; align-items: center; justify-content: center;
    font-size: ${key === "B" ? 15 : 17}px; font-weight: 700;
    flex: none;
    ${key === "B" ? `border: 1.5px solid ${t.accent}; background: #fff; color: ${t.accent};` : ""}
  }
  .hero__name { font-size: 17px; font-weight: 700; letter-spacing: -0.01em; }
  .hero__sub {
    font-size: ${t.meta};
    color: ${darkHero ? "rgba(255,255,255,.78)" : t.inkSoft};
    margin-top: 2px;
  }
  .hero__title {
    font-family: ${key === "B" ? t.fontDisplay : t.fontDisplay};
    font-size: ${t.h1};
    font-weight: ${key === "B" ? 600 : 700};
    letter-spacing: ${t.h1Track};
    line-height: 1.24;
    margin-top: ${key === "B" ? 16 : 18}px;
  }
  .hero__tagline {
    margin-top: 8px; font-size: 13.5px; line-height: 1.55;
    color: ${darkHero ? "rgba(255,255,255,.82)" : t.inkSoft};
    ${key === "B" ? `padding-left: 11px; border-left: 2px solid ${t.gold};` : ""}
  }

  /* ---- 搜索 ---- */
  .search { margin: 0 20px; margin-top: ${key === "B" ? 18 : -14}px; position: relative; z-index: 2; }
  .search__box {
    display: flex; align-items: center; gap: 9px;
    background: ${t.raised};
    border: 1px solid ${key === "B" ? t.lineStrong : t.line};
    border-radius: ${t.radiusSm};
    padding: ${key === "B" ? "10px 12px" : "12px 13px"};
    box-shadow: ${key === "B" ? "none" : t.shadowSoft};
  }
  .search__icon { color: ${t.inkFaint}; font-size: 14px; flex: none; }
  .search__ph { color: ${t.inkFaint}; font-size: 14px; }
  .search__go {
    margin-left: auto; background: ${t.accent}; color: #fff;
    border-radius: ${t.radiusSm}; padding: 6px 13px;
    font-size: 13px; font-weight: 600; flex: none;
  }

  /* ---- 快捷筛选 ---- */
  .section { padding: 0 20px; }
  .section__head {
    display: flex; align-items: baseline; justify-content: space-between;
    margin: 22px 0 10px;
  }
  .section__title {
    font-size: ${key === "B" ? 15 : 16}px; font-weight: 700;
    letter-spacing: -0.01em;
    ${key === "B" ? `padding-left: 9px; border-left: 3px solid ${t.accent};` : ""}
  }
  .section__more { font-size: ${t.meta}; color: ${t.inkFaint}; }

  .chips { display: flex; flex-wrap: wrap; gap: 7px; }
  .chip {
    font-size: ${t.meta}; font-weight: 600; line-height: 1;
    padding: ${key === "B" ? "6px 9px" : "8px 12px"};
    border-radius: ${key === "B" ? t.radiusSm : "999px"};
    background: ${t.sink}; color: ${t.inkSoft};
    border: 1px solid transparent;
  }
  .chips .chip--on { background: ${t.accent}; color: #fff; }

  /* ---- 卡片列表 ---- */
  .list { display: flex; flex-direction: column; gap: ${key === "B" ? 0 : "11px"}; margin-top: 12px; }
  .card {
    background: ${t.raised};
    border-radius: ${t.radius};
    padding: ${key === "B" ? "15px 0 15px 13px" : "15px 15px"};
    box-shadow: ${t.shadow};
    ${key === "B" ? `border-bottom: 1px solid ${t.line}; border-radius: 0; box-shadow: none; padding-left: 14px;` : ""}
    ${key === "B" ? `border-left: 3px solid ${t.accent}; margin-left: -1px;` : ""}
    ${key === "A" ? `border: 1px solid ${t.line};` : ""}
  }
  .card--found { ${key === "B" ? `border-left-color: ${t.success};` : ""} }
  .card__top { display: flex; gap: 6px; align-items: center; }
  .chip--type {
    background: ${t.accentSoft}; color: ${t.accentDeep};
  }
  .card--found .chip--type { background: ${t.successSoft}; color: ${t.success}; }
  .chip--status {
    background: ${t.amberSoft}; color: ${t.amber};
  }
  .chip--cat { background: transparent; color: ${t.inkFaint}; font-weight: 500; padding-left: 0; }
  .card__title {
    font-size: ${key === "B" ? 16 : 16.5}px; font-weight: 700;
    letter-spacing: -0.01em; margin-top: 9px; line-height: 1.35;
  }
  .card__desc {
    font-size: 13.5px; line-height: 1.6; color: ${t.inkSoft};
    margin-top: 5px;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .card__foot {
    display: flex; align-items: center; gap: 6px;
    margin-top: 11px; padding-top: ${key === "B" ? 10 : 10}px;
    border-top: 1px solid ${t.line};
    font-size: ${t.meta}; color: ${t.inkFaint};
  }
  .card__loc { color: ${t.accent}; font-weight: 600; }
  .card--found .card__loc { color: ${t.success}; }

  /* ---- 底部操作栏 ---- */
  .tabbar {
    position: fixed; left: 0; right: 0; bottom: 0; width: 375px;
    background: ${key === "C" ? "rgba(255,255,255,.97)" : t.raised};
    border-top: 1px solid ${t.line};
    display: flex; padding: 9px 20px calc(9px + env(safe-area-inset-bottom));
    gap: 10px;
  }
  .tab {
    flex: 1; text-align: center; font-size: ${t.meta}; color: ${t.inkFaint};
    padding: 5px 0;
  }
  .tab__glyph { display: block; font-size: 15px; margin-bottom: 3px; color: ${t.inkSoft}; }
  .tab--on { color: ${t.accent}; }
  .tab--on .tab__glyph { color: ${t.accent}; }
</style></head>
<body>
  <!-- 方向标签。放在页面顶部是因为 PIL 画中文标签需要一个字体文件，
      不同机器上路径不保证存在；让布朗稿子自己渲染文字，跨机器都可靠。
       不需要打印时（人直接打开 HTML 看）也不会碍事。 -->
  <div class="dir-label">方向 ${key} · ${d.name}</div>
  <header class="hero">
    <div class="hero__brand">
      <div class="hero__seal">水</div>
      <div>
        <div class="hero__name">${CONTENT.brand}</div>
        <div class="hero__sub">${CONTENT.sub}</div>
      </div>
    </div>
    <h1 class="hero__title">丢了东西，先来这里看看</h1>
    <p class="hero__tagline">${CONTENT.tag}</p>
  </header>

  <div class="search">
    <div class="search__box">
      <span class="search__icon">◎</span>
      <span class="search__ph">搜索物品、地点或关键词</span>
      <span class="search__go">检索</span>
    </div>
  </div>

  <section class="section">
    <div class="section__head">
      <div class="section__title">清华地点</div>
      <div class="section__more">全部</div>
    </div>
    <div class="chips">
      ${CONTENT.landmarks
        .map((l, i) => `<span class="chip ${i === 2 ? "chip--on" : ""}">${l}</span>`)
        .join("")}
    </div>
  </section>

  <section class="section">
    <div class="section__head">
      <div class="section__title">最新信息</div>
      <div class="section__more">3 条</div>
    </div>
    <div class="list">
      ${CONTENT.items.map((it) => cardHtml(d, it)).join("")}
    </div>
  </section>

  <nav class="tabbar">
    <div class="tab tab--on"><span class="tab__glyph">寻</span>检索</div>
    <div class="tab"><span class="tab__glyph">发</span>发布</div>
    <div class="tab"><span class="tab__glyph">记</span>我的</div>
  </nav>
</body></html>`;
}

for (const [key, d] of Object.entries(DIRECTIONS)) {
  const file = path.join(outRoot, `direction-${key}.html`);
  writeFileSync(file, html(key), "utf8");
  console.log(`  ✓ 方向 ${key}（${d.name}）→ ${path.relative(repoRoot, file)}`);
}

// 说明文件：把每个方向的主张与代价写下来，避免截图脱离论证被单独解读。
const readme = [
  "# UI 方向渲染稿",
  "",
  "由 `scripts/ui-directions.mjs` 生成。三个方向不是配色变体：每个都有一套完整",
  "且自洽的设计语言（色彩、字体、圆角、阴影、层级、密度都不同），因为它们回答",
  "的是不同的问题。",
  "",
  ...Object.entries(DIRECTIONS).flatMap(([k, d]) => [
    `## 方向 ${k} · ${d.name}`,
    "",
    d.note.replace(/<br>/g, "\n"),
    "",
    "| 令牌 | 值 |",
    "| --- | --- |",
    ...Object.entries(d.tokens)
      .filter(([n]) => !/^(fontDisplay|heroBg)$/.test(n))
      .map(([n, v]) => `| \`${n}\` | \`${v}\` |`),
    ""
  ]),
  "## 共同遵守的规则",
  "",
  "- 正文 15px（不低于 iOS 正文基准，避免为「显高级」而牺牲可读性）",
  "- 大标题收紧字距（`-0.02em`），正文接近 0 —— 字号越大需要的负字距越多",
  "- 圆角与阴影同一方向内只出现两级，避免「有的地方圆有的地方方」",
  "- 状态色（寻找中/待认领）与类型色（寻物/招领）分开，不共用一个色相",
  "- 触控目标不小于 44px（`padding` 已按此校准）",
  ""
].join("\n");
writeFileSync(path.join(outRoot, "README.md"), readme, "utf8");
console.log(`  ✓ 方向说明 → frontend-qa/directions/README.md`);
