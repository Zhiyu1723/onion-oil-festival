/**
 * 用真实 WXSS 渲染地图页与首页的地图入口，用于截图核验。
 *
 * 要验的重点：
 *   1. 地图是否真的铺满整屏（而不是被内容挤成一条）；
 *   2. 顶部浮层会不会盖住太多地图，图例在小字号下还能不能读清；
 *   3. 底部卡片会不会被自定义 tabbar 压住 —— 这是最容易出错的地方，
 *      因为两者都贴在底部，且 tabbar 是 fixed；
 *   4. 「另有 N 条未标位置」这条常驻提示会不会跟 tabbar 重叠；
 *   5. 两个图钉在真尺寸下能不能分辨（实心 vs 带芯）。
 *
 * 注意：`<map>` 在真机上是原生组件，浏览器里只能用近似块示意，
 * 看不到真实地图瓦片。但**图钉用的是真图片**，形状与颜色是真的。
 */
import path from "node:path";
import {
  globalTokens,
  readWxss,
  repoRoot,
  writePages
} from "./wxss-preview.mjs";

const appWxss = readWxss("app.wxss");
const homeWxss = readWxss("pages/home/index.wxss");
const mapWxss = readWxss("pages/map/index.wxss");
const tabbarWxss = readWxss("components/app-tabbar/index.wxss");

/** 图钉用真图片，形状与颜色才是真的。 */
const ASSETS = "../../apps/miniapp/miniprogram/assets";

const mapCanvasCss = `
  .map-stub {
    position: relative; width: 100%; height: 100%;
    background: linear-gradient(160deg, #eef1e8 0%, #e6ebdf 60%, #dfe6d6 100%);
    overflow: hidden;
  }
  /* 用细网格示意地图瓦片，纯装饰 */
  .map-stub::before {
    content: ""; position: absolute; inset: 0;
    background-image:
      linear-gradient(rgba(120,140,110,0.14) 1px, transparent 1px),
      linear-gradient(90deg, rgba(120,140,110,0.14) 1px, transparent 1px);
    background-size: 48px 48px;
  }
  .map-stub__roads { position: absolute; background: rgba(255,255,255,0.55); }
  .map-stub__label {
    position: absolute; bottom: 8px; left: 0; right: 0; text-align: center;
    font-size: 10px; color: #6b7a6b;
  }
  .stub-pin { position: absolute; }
  .stub-pin img { display: block; width: 100%; height: 100%; }

  /*
   * 两个「伪装成真实组件」的补丁，都是为了让溢出检测不误报。
   *
   * 1. 聚合列表在真机上是 <scroll-view>。浏览器里的 div 默认
   *    overflow: visible，于是「内容 214px、盒子 190px」会被算成溢出 ——
   *    而真机上那是**正常的滚动内容**。加上 auto 才与组件语义一致。
   * 2. 卡片本身在页面里没有显式 overflow。实测在浏览器里会多出 10px
   *    的「溢出」，来自字形：页面用的是 <text>（行内），模板里是 <div>
   *    （块级），行高微差把内容撑高了一点点。真机不会有这 10px，
   *    所以这里显式裁掉，免得截图核验里混进一条假警报。
   */
  .map-sheet__list { overflow-y: auto; }
  .map-sheet { overflow: hidden; }
`;

/**
 * 覆盖地图页里按视口算出来的尺寸。
 *
 * 页面写的是 `calc(100vh - 116rpx)`。浏览器里 100vh 就是 812px，所以
 * `100vh - 58px = 754px`，与真机一致 —— **不要**改成固定值，否则算出来的
 * 高度就跟页面里的 calc 对不上了。
 *
 * tabbar 保持组件里的 `position: fixed`：它固定在视口底部，所以位于
 * 754~812 这一段，正好落在页面之外。这样截图就能真实反映「卡片会不会
 * 被 tabbar 盖住」—— 之前把它改成 absolute 反而掩盖了这个问题。
 */
const overrideCss = `
  html, body { height: 812px; }
`;

/**
 * 按真机顺序摆几个图钉。
 *
 * 这里刻意把**聚合图钉与单个图钉混排**，且让两个聚合图钉挨得比较近 ——
 * 要验的正是「一屏里能不能一眼看出哪些是多个、哪些是单个」。
 * 选中态另给一个更大的深色水滴（见 PIN_SPEC 最后一条）。
 */
const PIN_SPEC = [
  // 聚合簇：圆形 + 数量
  { file: "cluster-4.png", w: 34, h: 34, left: 24, top: 214 },
  { file: "cluster-2.png", w: 34, h: 34, left: 300, top: 200 },
  { file: "cluster-9plus.png", w: 34, h: 34, left: 214, top: 300 },
  // 单个条目：水滴，实心 = 发布者选点 / 带芯 = 地名估算
  { file: "pin-estimate.png", w: 28, h: 35, left: 120, top: 176 },
  { file: "pin-user.png", w: 28, h: 35, left: 250, top: 236 },
  { file: "pin-estimate.png", w: 28, h: 35, left: 168, top: 372 },
  // 选中态：更大的深色图钉
  { file: "pin-user-active.png", w: 34, h: 42, left: 74, top: 330 }
];

function mapCanvas() {
  const pins = PIN_SPEC.map(
    (pin) =>
      `<div class="stub-pin" style="left:${pin.left}px;top:${pin.top}px;` +
      `width:${pin.w}px;height:${pin.h}px">` +
      `<img src="${ASSETS}/${pin.file}" alt=""></div>`
  ).join("\n");

  return `
    <div class="map-stub">
      <div class="map-stub__roads" style="left:0;top:150px;right:0;height:10px"></div>
      <div class="map-stub__roads" style="left:150px;top:0;bottom:0;width:10px"></div>
      <div class="map-stub__roads" style="left:0;top:330px;right:0;height:6px"></div>
      ${pins}
      <div class="map-stub__label">（&lt;map&gt; 原生组件在浏览器里只能示意）</div>
    </div>
  `;
}

/** 顶部浮层：标题 + 类型筛选 + 图例 + 聚合说明。 */
function hud() {
  return `
    <div class="map-hud">
      <div class="map-hud__head">
        <text class="map-hud__title">校园地图</text>
        <text class="map-hud__count">9 个图钉</text>
      </div>
      <div class="map-tabs" role="tablist">
        <button class="map-tab is-active">全部</button>
        <button class="map-tab">寻物</button>
        <button class="map-tab">招领</button>
      </div>
      <div class="map-legend">
        <div class="map-legend__item">
          <img class="map-legend__pin" src="${ASSETS}/pin-user.png" alt="">
          <text>发布者选点 · 4</text>
        </div>
        <div class="map-legend__item">
          <img class="map-legend__pin" src="${ASSETS}/pin-estimate.png" alt="">
          <text>地名估算 · 5</text>
        </div>
      </div>
      <div class="map-legend__note">
        <img class="map-legend__cluster" src="${ASSETS}/cluster-9plus.png" alt="">
        <text>数字是这个范围内的条数，点开看列表</text>
      </div>
    </div>
  `;
}

function tabbar() {
  return `
    <div class="app-tabbar">
      <div class="app-tabbar__inner">
        <button class="app-tabbar__item"><text class="app-tabbar__glyph">寻</text><text>检索</text></button>
        <button class="app-tabbar__item is-active"><text class="app-tabbar__glyph">图</text><text>地图</text></button>
        <button class="app-tabbar__item app-tabbar__item--primary"><text class="app-tabbar__glyph">发</text><text>发布</text></button>
        <button class="app-tabbar__item"><text class="app-tabbar__glyph">记</text><text>我的</text></button>
      </div>
    </div>
  `;
}

/** 底部卡片：点标记后弹出。 */
function sheet() {
  return `
    <div class="sheet-mask"></div>
    <div class="map-sheet">
      <div class="map-sheet__grip"></div>
      <div class="map-sheet__head">
        <div class="map-sheet__glyph map-sheet__glyph--lost">寻</div>
        <div class="map-sheet__headline">
          <text class="map-sheet__type">寻物</text>
          <text class="map-sheet__title">深蓝色保温杯，贴有校徽贴纸</text>
        </div>
      </div>
      <div class="map-sheet__facts">
        <text class="map-sheet__location">地点 · 六教（第六教学楼）</text>
        <div class="map-sheet__meta">
          <text class="map-sheet__source map-sheet__source--user">发布者选点</text>
          <text class="map-sheet__distance">距离 736 米</text>
        </div>
      </div>
      <div class="map-sheet__actions">
        <button class="button button--compact">查看详情</button>
        <button class="button button--compact button--secondary">收起</button>
      </div>
    </div>
  `;
}

/**
 * 底部卡片：点聚合簇后弹出的列表。
 *
 * 这是聚合功能的主要落点，所以要专门截图核验：
 *   - 列表限高后会不会把卡片撑得盖住整张地图；
 *   - 每行的标题/地点是否按预期截断；
 *   - 关键：列表变高之后，卡片顶部会不会顶到浮层、
 *     以及卡片底边有没有越过 tabbar。
 */
function groupSheet() {
  return `
    <div class="sheet-mask"></div>
    <div class="map-sheet">
      <div class="map-sheet__grip"></div>
      <div class="map-sheet__head">
        <div class="map-sheet__headline">
          <text class="map-sheet__title">这里有 5 条</text>
          <text class="map-sheet__subtitle">点某一条看详情</text>
        </div>
      </div>
      <div class="map-sheet__list">
        <button class="map-row">
          <div class="map-row__glyph map-sheet__glyph--lost">寻</div>
          <div class="map-row__body">
            <text class="map-row__title">深蓝色保温杯，贴有校徽贴纸</text>
            <text class="map-row__meta">六教（第六教学楼） · 距离 736 米</text>
          </div>
          <text class="map-row__arrow">›</text>
        </button>
        <button class="map-row">
          <div class="map-row__glyph map-sheet__glyph--found">招</div>
          <div class="map-row__body">
            <text class="map-row__title">黑色雨伞一把</text>
            <text class="map-row__meta">六教（第六教学楼） · 距离 740 米</text>
          </div>
          <text class="map-row__arrow">›</text>
        </button>
        <button class="map-row">
          <div class="map-row__glyph map-sheet__glyph--lost">寻</div>
          <div class="map-row__body">
            <text class="map-row__title">AirPods 左耳耳机（带保护壳）</text>
            <text class="map-row__meta">六教（第六教学楼） · 地点估算</text>
          </div>
          <text class="map-row__arrow">›</text>
        </button>
        <button class="map-row">
          <div class="map-row__glyph map-sheet__glyph--found">招</div>
          <div class="map-row__body">
            <text class="map-row__title">学生证</text>
            <text class="map-row__meta">六教（第六教学楼） · 距离 745 米</text>
          </div>
          <text class="map-row__arrow">›</text>
        </button>
        <button class="map-row">
          <div class="map-row__glyph map-sheet__glyph--lost">寻</div>
          <div class="map-row__body">
            <text class="map-row__title">钥匙串（挂一只木雕小猫）</text>
            <text class="map-row__meta">六教（第六教学楼） · 距离 750 米</text>
          </div>
          <text class="map-row__arrow">›</text>
        </button>
      </div>
    </div>
  `;
}

/** 首页的地图入口，以及一个空状态的地图页。 */
function homeEntry() {
  /*
   * 行内覆盖 `margin-top: 0` 与 `padding-top: 0`：
   * `.home-content` 原本用 `margin-top: -96rpx` 去压在 hero 上，而这段快照
   * 里没有 hero，负边距会把两张卡片顶到裁剪区之外（第一版截图就只剩下半张）。
   */
  return `
    <div class="shell home-content" style="margin-top:0;padding-top:24px">
      <button class="map-entry" hover-class="is-pressed">
        <div class="map-entry__pin">
          <img class="map-entry__pin-img" src="${ASSETS}/pin-user.png" alt="">
        </div>
        <div class="map-entry__text">
          <text class="map-entry__title">在校园地图上看</text>
          <text class="map-entry__sub">按位置看寻物与招领的分布</text>
        </div>
        <text class="map-entry__arrow">›</text>
      </button>
      <button class="map-entry is-pressed" hover-class="is-pressed">
        <div class="map-entry__pin">
          <img class="map-entry__pin-img" src="${ASSETS}/pin-user.png" alt="">
        </div>
        <div class="map-entry__text">
          <text class="map-entry__title">按下时的样子</text>
          <text class="map-entry__sub">浅紫底 + 统一按压缩放</text>
        </div>
        <text class="map-entry__arrow">›</text>
      </button>
    </div>
  `;
}

function emptyState() {
  return `
    <div class="map-page">
      <div class="map-page__canvas">${mapCanvas()}</div>
      ${hud()}
      <div class="map-state">
        <div class="map-state__card">
          <text class="map-state__title">这张地图上还没有位置</text>
          <text>3 条信息里没有一条标了位置（发布时可以在图上选点）。</text>
        </div>
      </div>
      ${tabbar()}
    </div>
  `;
}

const outDir = path.join(repoRoot, "frontend-qa", "location");

/** 地图页用到的样式：全局 token + 地图页 + tabbar + 地图替身 + 尺寸覆盖。 */
const mapCss = [
  globalTokens(appWxss),
  mapWxss,
  tabbarWxss,
  mapCanvasCss,
  overrideCss
];

writePages(outDir, {
  "map-page": {
    title: "地图页 · 默认（全部）",
    css: mapCss,
    snippet: `
      <div class="map-page">
        <div class="map-page__canvas">${mapCanvas()}</div>
        ${hud()}
        <div class="map-note">另有 3 条未标位置，不在这张图上</div>
        ${tabbar()}
      </div>
    `
  },
  "map-page-sheet": {
    title: "地图页 · 点选单个条目后的卡片",
    css: mapCss,
    snippet: `
      <div class="map-page">
        <div class="map-page__canvas">${mapCanvas()}</div>
        ${hud()}
        ${sheet()}
        ${tabbar()}
      </div>
    `
  },
  "map-page-group": {
    title: "地图页 · 点选聚合簇后的列表",
    css: mapCss,
    snippet: `
      <div class="map-page">
        <div class="map-page__canvas">${mapCanvas()}</div>
        ${hud()}
        ${groupSheet()}
        ${tabbar()}
      </div>
    `
  },
  "map-page-empty": {
    title: "地图页 · 没有位置时的空状态",
    css: mapCss,
    snippet: emptyState()
  },
  "home-map-entry": {
    title: "首页 · 地图入口",
    css: [globalTokens(appWxss), homeWxss],
    snippet: homeEntry()
  }
});

console.log(`\n  输出目录：${path.relative(repoRoot, outDir)}`);
console.log("  下一步：用 Playwright 截图（scripts/map-shot.py）");
