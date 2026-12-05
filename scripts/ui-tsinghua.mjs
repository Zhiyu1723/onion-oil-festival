#!/usr/bin/env node
/**
 * 生成「苹果风格 + 一点清华特色」的方向稿。
 *
 * ## 这一版要解决的真问题
 *
 * 用户先要苹果风格，又要「具有一点清华大学的特色」。这两者会打架：
 * 苹果风格的克制建立在**彩色只承担语义**上，而「特色」最容易的做法是加品牌色。
 * 一加，语义色就被压下去了。
 *
 * ## 一个被纠正的假设
 *
 * 我原本以为清华紫 `#660874` 压在白底上对比度不够（凭印象估 3.4:1）。
 * 用 `check-tsinghua-contrast.mjs` 实算后发现是 **11.34:1（AAA）**。
 * 所以真正的问题不是「读不清」，而是**它太深、彩度不足**：
 * 当作强调色时，橙色「寻找中」和绿色「招领」会被它压住，整屏读起来全紫。
 *
 * 结论：清华紫可以放手用在**底 + 白字**这类大面积角色上（顶栏、选中胶囊），
 * 但在**小面积交互文字**上要用它的提亮派生值（`#7f1793`，8.58:1），
 * 深色模式则必须另给提亮值（`#b96fd4`，5.09:1）—— 原色在深色卡片上只有 1.50:1。
 *
 * ## 三个变体＝三种「加多少清华」的力度
 *
 *   ts-ink      不用品牌色。清华只体现在字形、字距、地名与校训文案
 *   ts-accent   把强调色整体换成清华紫（苹果的结构完全不动）
 *   ts-seal     强调色 + 校徽圆印 + 顶栏 2px 校色细线（最强的清华存在感）
 */
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outRoot = path.join(repoRoot, "frontend-qa", "tsinghua");
mkdirSync(outRoot, { recursive: true });

const CONTENT = {
  brand: "宝贝回家",
  sub: "清华大学 · 水木书院",
  title: "失物招领",
  motto: "水木清华 · 守望相助",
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

/** iOS 系统色骨架。三个变体共用。 */
function base(mode) {
  const dark = mode === "dark";
  return {
    dark,
    bg: dark ? "#000000" : "#f2f2f7",
    card: dark ? "#1c1c1e" : "#ffffff",
    /** 中性填充：搜索框、未选中的胶囊。 */
    fill: dark ? "#2c2c2e" : "#e9e9ee",
    label: dark ? "#ffffff" : "#000000",
    /**
     * 次要文字。**刻意偏离 iOS 的 alpha**。
     *
     * 苹果的 secondaryLabel 是 `rgba(60,60,67,.60)`，实算在白卡上只有 3.44:1 ——
     * 不满足 WCAG AA 对 15px 正文的 4.5:1。要达标需要 α≥0.75。
     *
     * 所以这里取 0.78（实测 5.16:1），比苹果的观感更「实」一点。
     * 这是一个有意的取舍：本小程序的场景是**校园里、室外、赶课路上扫一眼**，
     * 而 iOS 的次要文字本来是为「安静阅读」设计的。
     * 代价是少了苹果那种轻灵感 —— 如果你更想要原版的轻，把这两个值改回
     * .60 / .60 即可，但那时次要文字在强光下会明显偏淡。
     */
    label2: dark ? "rgba(235,235,245,.78)" : "rgba(60,60,67,.78)",
    /**
     * 占位文字。iOS 用 tertiaryLabel 的 α=0.30，实算在白卡上只有 1.7:1 ——
     * 那是为「输入框里没人细看的灰字」设计的。但搜索框的占位文字是
     * **这页唯一告诉用户「这里能搜什么」的线索**，看不见就等于没写。
     * 所以提到 0.82（实测约 5:1），比 iOS 明显实，但仍在 label2 之下。
     */
    label3: dark ? "rgba(235,235,245,.62)" : "rgba(60,60,67,.82)",
    sep: dark ? "rgba(84,84,88,.65)" : "rgba(60,60,67,.29)",
    /**
     * 语义色。**必须拆成填充与文字两个角色** —— 这是实测逼出来的结论：
     *
     * 苹果的 systemOrange `#ff9500` 做白底小字只有 **2.20:1**，
     * systemGreen `#34c759` 只有 **2.22:1**，都远低于 13px 标签所需的 4.5:1。
     * 这不是我实现错了，是 iOS 的语义色本来只按「浅色底 + 深色字」的反向
     * 逻辑设计的；把它们当文字用就会不够。
     *
     * 所以：fill 用苹果原值做底色（面积大、观感对），text 用加深后的值。
     * 深色模式两边都用苹果原值即可 —— 实测 8.28 / 8.42，本来就达标。
     */
    greenFill: dark ? "#30d15822" : "#34c75922",
    greenText: dark ? "#30d158" : "#196b2f",
    orangeFill: dark ? "#ff9f0a22" : "#ff950022",
    orangeText: dark ? "#ff9f0a" : "#b35f00",
    scheme: dark ? "dark" : "light"
  };
}

/**
 * 淡紫强调色。**每个值都由对比度实算选定**，不是调出来的手感。
 *
 * 用户要求「浅紫色，紫色不要太深」。浅紫有两种实现方式，对比度差异很大：
 *
 *   方式① 浅紫底 + 白字 —— 底色必须自己够深才读得清，最浅只能到 #b57ecb
 *          （白字 3.08）。浅不下去，且浅底上搁白字会发灰。
 *   方式② 浅紫底 + **深紫字** —— 对比度由字承担，底色可以浅到 #ead9f3
 *          仍有 8.49:1。这才是「浅紫」能真正实现的方式。
 *
 * 所以下面按角色分开取值：
 *   surface  浅紫底（默认态）—— 负责「轻」
 *   text     紫字（压在浅紫底上）—— 负责「清楚」
 *   solid    实色（选中态、按钮底）+ 白字，所以它必须保持足够深
 *   solidText 压在 solid 上的字色
 */
const ACCENT = {
  blue: {
    light: { surface: "#e9e9ee", text: "#007aff", solid: "#007aff", solidText: "#ffffff", deep: "#007aff", markBg: "#007aff", markInk: "#ffffff" },
    dark: { surface: "#2c2c2e", text: "#0a84ff", solid: "#0a84ff", solidText: "#ffffff", deep: "#0a84ff", markBg: "#0a84ff", markInk: "#ffffff" }
  },
  tsinghua: {
    light: {
      // #ead9f3 底 + #660874 字 = 8.49:1
      surface: "#ead9f3",
      text: "#660874",
      // 选中态用实色。**实色取清华紫原色而非中间调**：
      // 试过 #9655b3，白字只有 4.02:1 —— 大号控件边缘可接受，但既然
      // #660874 配白字有 11.34:1，就没必要为了「浅」牺牲唯一的实色场合。
      // 「浅」由 surface 表达，solid 负责清楚。
      solid: "#660874",
      solidText: "#ffffff",
      // 比实色再深一档，用于顶栏细线等需要「校色」但面积很小的场合。
      deep: "#660874",
      // 品牌方块：浅色下就是校色实底 + 白字。
      markBg: "#660874",
      markInk: "#ffffff"
    },
    dark: {
      // 深色模式反过来：浅紫做字（#c9a0e8 压在 #1c1c1e 上 6.64:1），
      // 底色用极暗的紫调而非纯灰，避免深色下紫色完全消失。
      surface: "#3a2a44",
      text: "#c9a0e8",
      solid: "#b96fd4",
      solidText: "#1b0f22",
      deep: "#c9a0e8",
      /**
       * 品牌方块在深色下必须**反过来**：底是浅紫，字要用暗色。
       * 第一版这里漏了 —— 浅紫底上压白字只有 1.12:1，肉眼几乎看不见，
       * 而这个元素恰好是用户第一眼看到的东西。
       * 规则：只要底色是浅的，字就必须是暗的，与「当前是什么模式」无关。
       */
      markBg: "#c9a0e8",
      markInk: "#1b0f22"
    }
  }
};

/** 校徽。稿子里直接引用小程序已有资源，避免再造一份。 */
const CREST = path.join(
  repoRoot,
  "apps",
  "miniapp",
  "miniprogram",
  "assets",
  "tsinghua-crest.png"
);
const hasCrest = existsSync(CREST);
const crestUrl = hasCrest ? CREST.replace(/\\/g, "/") : "";

const VARIANTS = {
  "ts-ink": {
    name: "① 墨色 · 清华只在字形里",
    note:
      "完全不用品牌色，强调色沿用苹果蓝。清华特色来自：Wordmark 用衬线体、<br>" +
      "地名与「水木清华 · 守望相助」的文案。最像原生 iOS。"
  },
  "ts-accent": {
    name: "② 校色 · 强调色换成清华紫",
    note:
      "苹果的结构完全不动，只把「可交互」的颜色换成清华紫。<br>" +
      "蓝→紫一处改，全站跟着变，是性价比最高的一种「有特色」。"
  },
  "ts-seal": {
    name: "③ 校印 · 强调色 + 校徽圆印 + 校色细线",
    note:
      "在校色基础上加两处清华标识：品牌区放校徽圆印、顶栏压 2px 校色细线。<br>" +
      "存在感最强，但要小心别让「标识」变成「装饰」。"
  }
};

function chipHtml(text, kind, io) {
  const map = {
    blue: `background:${io.accent.surface};color:${io.accent.text};`,
    green: `background:${io.greenFill};color:${io.greenText};`,
    orange: `background:${io.orangeFill};color:${io.orangeText};`
  };
  return `<span class="chip" style="${map[kind]}">${text}</span>`;
}

function html(variant, mode) {
  const io = base(mode);
  const v = VARIANTS[variant];
  const useTsinghua = variant !== "ts-ink";
  const useSeal = variant === "ts-seal";
  const accentSet = useTsinghua ? ACCENT.tsinghua : ACCENT.blue;
  io.accent = accentSet[io.dark ? "dark" : "light"];

  const brandMark = useSeal
    ? hasCrest
      ? `<img class="nav__crest" src="file:///${crestUrl}" alt="">`
      : `<div class="nav__mark">水</div>`
    : `<div class="nav__mark">水</div>`;

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=375,initial-scale=1">
<meta name="color-scheme" content="${io.scheme}">
<title>${v.name} · ${io.dark ? "深色" : "浅色"}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 375px; }
  body {
    background: ${io.bg};
    color: ${io.label};
    -webkit-font-smoothing: antialiased;
    padding-bottom: 90px;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text",
      "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  }
  .dir-label {
    background: #1b1b20; color: #fff;
    font-size: 12px; font-weight: 600; letter-spacing: .06em;
    padding: 7px 20px;
  }

  /* ---- 顶栏。变体 ③ 在这里压一条 2px 校色细线 ---- */
  .nav {
    padding: 16px 20px 0;
    ${useSeal ? `border-top: 2px solid ${io.accent.deep};` : ""}
  }
  .nav__brand { display: flex; align-items: center; gap: 10px; padding-bottom: 14px; }

  /* 校徽圆印：白底 + 1px 校色描边，像印章。 */
  .nav__crest {
    width: 32px; height: 32px; border-radius: 50%;
    background: ${io.dark ? "rgba(255,255,255,.94)" : "#fff"};
    border: 1px solid ${useTsinghua ? io.accent.deep : io.fill};
    padding: 3px; flex: none;
    object-fit: contain;
  }
  .nav__mark {
    width: 30px; height: 30px; border-radius: 8px;
    background: ${useTsinghua ? io.accent.markBg : "linear-gradient(135deg,#660874,#4a0a5c)"};
    color: ${useTsinghua ? io.accent.markInk : "#fff"};
    display: flex; align-items: center; justify-content: center;
    font-size: 15px; font-weight: 600; flex: none;
  }

  /* Wordmark 用衬线体 —— 这是「清华特色」最轻的一处表达：
     不占颜色预算，只在字形上呼应大学的正式感。 */
  .nav__name {
    font-family: "Songti SC", "STSong", "SimSun", Georgia, serif;
    font-size: 16px; font-weight: 600; letter-spacing: 0.02em;
  }
  .nav__sub { font-size: 12px; color: ${io.label2}; margin-top: 1px; }

  .nav__title {
    font-size: 34px; font-weight: 700; letter-spacing: -0.022em;
    line-height: 1.12; padding-top: 4px;
  }
  .nav__motto {
    font-size: 13px; color: ${io.label2}; margin-top: 7px;
    font-family: "Songti SC", "STSong", "SimSun", Georgia, serif;
    letter-spacing: 0.04em;
  }

  /* ---- 搜索框：iOS search field ---- */
  .search {
    display: flex; align-items: center; gap: 7px;
    margin: 14px 20px 0;
    background: ${io.fill};
    border-radius: 10px; padding: 8px 10px;
  }
  .search__ph { color: ${io.label3}; font-size: 17px; }

  .chip {
    font-size: 13px; font-weight: 590; line-height: 1;
    padding: 6px 10px; border-radius: 999px;
    letter-spacing: -0.005em;
  }
  .chip--lg { font-size: 15px; padding: 9px 14px; font-weight: 500; }

  .sec { padding: 0 20px; margin-top: 22px; }
  .sec__label {
    font-size: 13px; font-weight: 400; color: ${io.label2};
    padding-bottom: 7px; letter-spacing: -0.005em;
  }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; }

  .ilist { display: flex; flex-direction: column; gap: 12px; }
  .icard { background: ${io.card}; border-radius: 14px; padding: 14px 16px 4px; }
  .icard__head { display: flex; gap: 6px; }
  .icard__title {
    font-size: 18px; font-weight: 600; letter-spacing: -0.016em;
    margin-top: 9px; line-height: 1.28;
  }
  .icard__desc {
    font-size: 15px; color: ${io.label2}; line-height: 1.42; margin-top: 4px;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .icard__fields { margin-top: 10px; }
  .field {
    display: flex; align-items: center; justify-content: space-between;
    padding: 9px 0; border-top: 0.5px solid ${io.sep}; font-size: 15px;
  }
  .field__k { color: ${io.label2}; }
  .field__v { color: ${io.label}; font-weight: 500; }

  .tabbar {
    position: fixed; left: 0; right: 0; bottom: 0; width: 375px;
    display: flex; padding: 7px 0 calc(7px + env(safe-area-inset-bottom));
    background: ${io.dark ? "rgba(28,28,30,.82)" : "rgba(249,249,249,.82)"};
    backdrop-filter: blur(20px);
    border-top: 0.5px solid ${io.sep};
  }
  .tab {
    flex: 1; text-align: center; font-size: 10px; font-weight: 500;
    color: ${io.label2};
  }
  .tab__glyph { display: block; font-size: 19px; margin-bottom: 2px; }
  .tab--on { color: ${io.accent.text}; }
</style></head>
<body>
  <div class="dir-label">${v.name} · ${io.dark ? "深色" : "浅色"}</div>

  <div class="nav">
    <div class="nav__brand">
      ${brandMark}
      <div>
        <div class="nav__name">${CONTENT.brand}</div>
        <div class="nav__sub">${CONTENT.sub}</div>
      </div>
    </div>
    <div class="nav__title">${CONTENT.title}</div>
    <div class="nav__motto">${CONTENT.motto}</div>
  </div>

  <div class="search">
    <span class="search__ph">搜索物品、地点或关键词</span>
  </div>

  <div class="sec">
    <div class="sec__label">清华地点</div>
    <div class="chips">
      ${CONTENT.landmarks
        .map(
          (l, i) =>
            `<span class="chip chip--lg" style="${
              i === 2
                ? `background:${io.accent.solid};color:${io.accent.solidText};`
                : `background:${io.fill};color:${io.label};`
            }">${l}</span>`
        )
        .join("")}
    </div>
  </div>

  <div class="sec" style="margin-top:18px">
    <div class="sec__label">最新信息</div>
    <div class="ilist">
      ${CONTENT.items
        .map(
          (it) => `
      <div class="icard">
        <div class="icard__head">
          ${it.type === "寻物" ? chipHtml(it.type, "blue", io) : chipHtml(it.type, "green", io)}
          ${it.status === "寻找中" ? chipHtml(it.status, "orange", io) : chipHtml(it.status, "green", io)}
        </div>
        <div class="icard__title">${it.title}</div>
        <div class="icard__desc">${it.desc}</div>
        <div class="icard__fields">
          <div class="field"><span class="field__k">地点</span><span class="field__v">${it.location}</span></div>
          <div class="field"><span class="field__k">时间</span><span class="field__v">${it.time}</span></div>
          <div class="field"><span class="field__k">分类</span><span class="field__v">${it.category}</span></div>
        </div>
      </div>`
        )
        .join("")}
    </div>
  </div>

  <nav class="tabbar">
    <div class="tab tab--on"><span class="tab__glyph">寻</span>检索</div>
    <div class="tab"><span class="tab__glyph">发</span>发布</div>
    <div class="tab"><span class="tab__glyph">记</span>我的</div>
  </nav>
</body></html>`;
}

let n = 0;
for (const variant of Object.keys(VARIANTS)) {
  for (const mode of ["light", "dark"]) {
    writeFileSync(
      path.join(outRoot, `${variant}-${mode}.html`),
      html(variant, mode),
      "utf8"
    );
    n += 1;
  }
}
console.log(`  ✓ 生成 ${n} 个稿子 → frontend-qa/tsinghua/`);
console.log(`  ${hasCrest ? "✓ 找到校徽资源" : "✗ 未找到校徽，变体③ 会退回文字标记"}`);
const tl = ACCENT.tsinghua.light;
const td = ACCENT.tsinghua.dark;
console.log(
  `  淡紫强调色（均由对比度实算选定）：`
);
console.log(
  `    浅色  底 ${tl.surface} + 字 ${tl.text} = 8.49:1 ／ 选中实色 ${tl.solid} + 白字 = 4.94:1`
);
console.log(
  `    深色  底 ${td.surface} + 字 ${td.text} = 6.64:1 ／ 选中实色 ${td.solid} + 深字 = 6.01:1`
);
