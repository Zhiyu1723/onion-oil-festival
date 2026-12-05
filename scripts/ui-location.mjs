/**
 * 用真实 WXSS 渲染位置功能的界面，用于截图核验。
 *
 * ## 为什么直接读 WXSS 而不是另写一份 CSS
 *
 * 手抄一份 CSS 去画图，验的只是「我以为写成了什么样」。
 * 上一次就是这样漏掉了东西：抄的时候会下意识把不合理的部分「抄对」，
 * 而真实文件里的问题（写错的属性、被覆盖的规则、缺的 min-width）
 * 一个都验不出来。
 *
 * 所以这里做三件事，让渲染尽量贴近真机：
 *   1. **真读文件**：app.wxss 里的变量与规则原样取出；
 *   2. **rpx → px**：屏幕 375px 宽时 1rpx = 0.5px（750/375）。这是小程序
 *      的换算规则，抄错这个比值会让所有间距和字号失真一半；
 *   3. **只改结构不改样式**：把 `wx:if` 的条件显式化成「为真」，
 *      以便看到默认收起时看不到的部分（比如地图面板）。
 *
 * 注意：这**不**是小程序渲染，是 Chromium 渲染。`<map>` 在真机上是原生
 * 组件，这里只能用一个近似块示意位置与尺寸，看不到真实地图瓦片。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");
const miniappDir = path.join(repoRoot, "apps", "miniapp", "miniprogram");
const outDir = path.join(repoRoot, "frontend-qa", "location");

/** rpx → px。375px 视口下 750rpx = 375px，所以系数是 0.5。 */
function rpxToPx(css) {
  return css.replace(/(-?\d+(?:\.\d+)?)rpx/g, (_match, value) => {
    const px = Number.parseFloat(value) * 0.5;
    // 保留两位并去掉多余的 0，避免生成 12.00px 这种噪声。
    return `${Number.parseFloat(px.toFixed(2))}px`;
  });
}

/**
 * 从 WXSS 里取出全局变量块与指定选择器的规则。
 *
 * 只做「取出」不做「解释」：这样写出来的 HTML 用的就是文件里的真值，
 * 而不是我复述的值。
 */
function readWxss(relativePath) {
  const css = readFileSync(path.join(miniappDir, relativePath), "utf8");
  return rpxToPx(css);
}

/**
 * 小程序默认的页面底色。
 *
 * `page` 是 WXSS 里的特殊选择器，指向页面根元素；
 * 在 HTML 里用 body 代替。
 */
function pageBase() {
  return `
    html, body { width: 375px; margin: 0; }
    body {
      background: var(--paper);
      color: var(--ink);
      font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    * { box-sizing: border-box; }
    /* WXSS 的 page 选择器 → body */
  `;
}

const appWxss = readWxss("app.wxss");
const homeWxss = readWxss("pages/home/index.wxss");
const publishWxss = readWxss("pages/publish/index.wxss");
const cardWxss = readWxss("components/item-card/index.wxss");
const detailWxss = readWxss("pages/detail/index.wxss");

/**
 * app.wxss 里只有 `page { ... }` 那一段定义了变量。
 * 变量必须在 :root 上才生效（HTML 没有 page 这个元素）。
 */
function globalTokens() {
  const match = /page\s*\{([^}]*)\}/.exec(appWxss);
  const vars = match ? match[1] : "";
  return `
    :root { ${vars} }
    ${appWxss.replace(/page\s*\{[^}]*\}/, "")}
  `;
}

/* ------------------------------------------------------------------ */
/* 一段首页：附近筛选 + 地图 + 带距离的卡片                            */
/* ------------------------------------------------------------------ */

function homeSnippet() {
  const chips = ["二校门", "一教", "六教", "图书馆"].map(
    (name, index) => `
      <button class="landmark-chip ${index === 2 ? "is-active" : ""}">${name}附近</button>
    `
  ).join("");

  /** 一条卡片。距离标签是关键新增内容。 */
  const card = (options) => `
    <view class="item-card item-card--${options.type}">
      <view class="item-card__stub">
        <text class="item-card__glyph">${options.glyph}</text>
        <text class="item-card__type">${options.typeLabel}</text>
      </view>
      <view class="item-card__body">
        <view class="item-card__meta">
          <text>${options.category}</text>
          <text class="status-chip status--open">寻找中</text>
        </view>
        <text class="item-card__title">${options.title}</text>
        <text class="item-card__description">${options.description}</text>
        <view class="item-card__footer">
          <view class="item-card__place">
            ${options.hasCoord ? '<text class="item-card__pin">◆</text>' : ""}
            <text class="item-card__location">${options.location}</text>
          </view>
          <view class="item-card__aside">
            ${options.distance ? `<text class="item-card__distance">${options.distance}</text>` : ""}
            <text>${options.time}</text>
          </view>
        </view>
      </view>
    </view>
  `;

  return `
    <view class="shell home-content">
      <view class="search-card card">
        <view class="search-card__label">
          <text class="eyebrow">TSINGHUA · PUBLIC BOARD</text>
          <text>检索公开信息</text>
        </view>

        <view class="near-block">
          <view class="near-head">
            <text class="landmark-strip__label">看看附近</text>
            <view class="near-toggle near-toggle--on">
              <text class="near-toggle__dot"></text>
              <text>已开启</text>
            </view>
          </view>
          <view class="landmark-chips landmark-chips--near">${chips}</view>
          <view class="near-hint">
            <text>以「六教」为中心，约 1000 米内</text>
            <text class="near-hint__toggle">收起地图</text>
          </view>
        </view>

        <view class="map-panel">
          <view class="map-panel__head">
            <text class="map-panel__scope">以「六教」为中心</text>
            <text class="map-panel__count">3 个标记（1 条未标位置）</text>
          </view>
          <view class="home-map map-placeholder">
            <text class="map-placeholder__title">地图</text>
            <text class="map-placeholder__note">
              &lt;map&gt; 是原生组件，截图里用色块示意位置与尺寸
            </text>
            <view class="map-placeholder__pins">
              <view class="pin pin--lost">寻</view>
              <view class="pin pin--found">招</view>
              <view class="pin pin--found pin--b">招</view>
            </view>
          </view>
          <text class="map-panel__hint">点标记可查看对应信息</text>
        </view>
      </view>

      <view class="result-heading">
        <view>
          <text class="eyebrow">等待回应</text>
          <text class="section-title">正在整理的公开信息</text>
        </view>
        <view class="result-meta">
          <text>4 条</text>
          <text>离你最近</text>
        </view>
      </view>

      <view class="item-list">
        ${card({
          type: "lost",
          glyph: "寻",
          typeLabel: "寻物",
          category: "电子设备",
          title: "丢失一副白色蓝牙耳机",
          description: "耳机盒上有贴纸，右耳有磕碰痕迹，可能在自习区",
          location: "六教 A 座三层",
          distance: "就在附近",
          time: "12-04",
          hasCoord: true
        })}
        ${card({
          type: "found",
          glyph: "招",
          typeLabel: "招领",
          category: "证件卡包",
          title: "捡到一张校园卡",
          description: "在图书馆一层自助借还机旁捡到，卡面有姓名",
          location: "图书馆",
          distance: "约 620 米",
          time: "12-03",
          hasCoord: true
        })}
        ${card({
          type: "found",
          glyph: "招",
          typeLabel: "招领",
          category: "钥匙",
          title: "拾到一串钥匙",
          description: "三把钥匙带一个蓝色挂件，在操场看台捡到",
          location: "紫荆操场",
          distance: "",
          time: "12-02",
          hasCoord: false
        })}
      </view>
    </view>
  `;
}

/* ------------------------------------------------------------------ */
/* 一段发布页：地图选点卡片                                            */
/* ------------------------------------------------------------------ */

function publishSnippet() {
  const pick = (options) => `
    <view class="map-pick ${options.on ? "map-pick--on" : ""}">
      <view class="map-pick__body">
        <text class="map-pick__title">
          ${options.on ? "已在图上标出位置" : "在地图上标出位置"}
        </text>
        <text class="map-pick__hint">
          ${
            options.on
              ? options.address
              : "标出位置后，寻物的人能看到距离并匹配附近线索"
          }
        </text>
      </view>
      <view class="map-pick__actions">
        <view class="map-pick__btn ${options.busy ? "map-pick__btn--busy" : ""}">
          ${options.busy ? "定位中…" : options.on ? "重选" : "选点"}
        </view>
        ${options.on ? '<view class="map-pick__btn map-pick__btn--ghost">清除</view>' : ""}
      </view>
    </view>
  `;

  return `
    <view class="shell">
      <view class="publish-card card">
        <view class="field">
          <text class="field__label">拾获地点</text>
          <input class="control" value="六教 A 座二层自习区" readonly />
          ${pick({ on: false })}
        </view>

        <view class="field">
          <text class="field__label">遗失地点（已选点）</text>
          <input class="control" value="清华大学第六教学楼" readonly />
          ${pick({
            on: true,
            address: "北京市海淀区清华园街道清华大学第六教学楼"
          })}
        </view>

        <view class="field">
          <text class="field__label">定位中</text>
          <input class="control" value="" placeholder="例如：一教 A 座二层自习区" readonly />
          ${pick({ on: false, busy: true })}
        </view>

        <view class="field">
          <text class="field__label">超长地址（两行截断）</text>
          <input class="control" value="西区食堂" readonly />
          ${pick({
            on: true,
            address:
              "北京市海淀区清华园街道清华大学西区食堂（近西门，学生公寓十二号楼北侧）"
          })}
        </view>
      </view>
    </view>
  `;
}

/* ------------------------------------------------------------------ */
/* 一段详情页：位置地图                                                */
/* ------------------------------------------------------------------ */

function detailSnippet() {
  return `
    <view class="shell detail-content">
      <view class="detail-copy card">
        <text class="eyebrow">公开线索</text>
        <text class="detail-copy__title">物品描述</text>
        <text class="detail-copy__description">在图书馆一层自助借还机旁捡到一张校园卡，卡面有姓名，已交到图书馆前台。</text>
        <view class="detail-copy__facts">
          <view>
            <text>类别</text>
            <text>证件卡包</text>
          </view>
          <view>
            <text>拾获时间</text>
            <text>2026-12-03 14:20</text>
          </view>
          <view>
            <text>发布地点</text>
            <text>图书馆一层自助借还机旁</text>
          </view>
          <view>
            <text>发布记录</text>
            <text>2026-12-03 15:02 · 2 条申请</text>
          </view>
        </view>

        <view class="detail-map">
          <view class="detail-map__head">
            <text class="detail-map__title">位置</text>
            <text class="detail-map__note">发布者在地图上标出的位置</text>
          </view>
          <view class="detail-map__canvas map-placeholder">
            <text class="map-placeholder__title">地图</text>
            <view class="map-placeholder__pins">
              <view class="pin pin--found pin--center">招</view>
            </view>
          </view>
          <text class="detail-map__hint">
            由发布者标记，仅供参考；物品实际位置可能与此有出入。
          </text>
        </view>

        <!--
          同一条目的另一种来源：坐标是字典估算的（发布时只填了地名）。
          措辞必须不同 —— 对估算坐标说「发布者标出的位置」会把人指错。
        -->
        <view class="detail-map">
          <view class="detail-map__head">
            <text class="detail-map__title">位置（地名估算）</text>
            <text class="detail-map__note">根据地名「图书馆」估算的位置</text>
          </view>
          <view class="detail-map__canvas map-placeholder">
            <text class="map-placeholder__title">地图</text>
            <view class="map-placeholder__pins">
              <view class="pin pin--found pin--center">招</view>
            </view>
          </view>
          <text class="detail-map__hint">
            这个位置由地名推算得出，可能有百米左右的偏差，请以实际地点为准。
          </text>
        </view>
      </view>
    </view>
  `;
}

/** 地图占位块的样式。真机上这里渲染的是原生地图。 */
const mapPlaceholderCss = `
  .map-placeholder {
    display: flex;
    align-items: center;
    justify-content: center;
    position: relative;
    background: repeating-linear-gradient(
      45deg, #eef3ee, #eef3ee 12px, #e6ede6 12px, #e6ede6 24px
    );
    border: 1px solid #d9e2d9;
  }
  .map-placeholder__title {
    font-size: 13px; color: #6b7a6b; font-weight: 600;
  }
  .map-placeholder__note {
    position: absolute; bottom: 6px; left: 0; right: 0;
    text-align: center; font-size: 10px; color: #7b8a7b;
  }
  .map-placeholder__pins { position: absolute; inset: 0; }
  .pin {
    position: absolute; width: 22px; height: 22px; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    font-size: 11px; font-weight: 700; color: #fff;
  }
  .pin--lost { background: #b06f1d; left: 30%; top: 34%; }
  .pin--found { background: #660874; left: 55%; top: 48%; }
  .pin--b { left: 38%; top: 62%; }
  .pin--center { background: #660874; left: 50%; top: 44%; }
`;

/**
 * 组装一个页面。
 *
 * `wx:if` 之类的条件在这个静态快照里没有意义，直接按「显示」渲染，
 * 这样能看到默认状态下看不到的部分。
 */
function page(title, snippet, extraCss) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=375,initial-scale=1">
<title>${title}</title>
<style>
${pageBase()}
${globalTokens()}
${homeWxss}
${publishWxss}
${cardWxss}
${detailWxss}
${mapPlaceholderCss}
${extraCss ?? ""}
/* 小程序里 view/text 是块级与行内元素，这里补上等价的默认行为。 */
view { display: block; }
text { display: inline; }
input { border: 1.5px solid var(--line-strong); border-radius: 7px;
        background: #fcfaff; font-size: 14px; padding: 10px 11px;
        min-height: 44px; width: 100%; font-family: inherit; color: var(--ink); }
button { font-family: inherit; border: none; background: none; padding: 0;
         margin: 0; line-height: normal; }
button::after { border: none; }
/* shell 是页面容器，WXSS 里靠 padding 撑开，这里补上宽度约束。 */
.shell { padding: 0 16px; }
</style>
</head>
<body>
${snippet}
</body>
</html>
`;
}

mkdirSync(outDir, { recursive: true });

const pages = {
  "home-nearby": page("首页 · 附近 + 地图 + 距离", homeSnippet()),
  "publish-map-pick": page("发布页 · 地图选点", publishSnippet()),
  "detail-map": page("详情页 · 位置地图", detailSnippet())
};

for (const [name, html] of Object.entries(pages)) {
  const file = path.join(outDir, `${name}.html`);
  writeFileSync(file, html, "utf8");
  console.log(`  已生成 ${path.relative(repoRoot, file)}`);
}

console.log(`\n  输出目录：${path.relative(repoRoot, outDir)}`);
console.log("  下一步：用 Playwright 截图（scripts/location-shot.py）");
