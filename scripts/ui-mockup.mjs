/**
 * 用**真实 WXSS** 渲染这次按风格稿改过的四个主页面，供截图核验。
 *
 * ## 为什么要这么做
 *
 * 这次改版动的是版式（紫色头部 + 白卡负 margin 压上来、自定义导航栏、
 * 纯 CSS 画的图标）。这些东西的共同问题是：**改错了在代码里看不出来**。
 *   - 负 margin 压过头 → 白卡盖住头部文案；
 *   - 导航栏 padding 写错 → 标题压在微信胶囊底下；
 *   - 图标只用 border 画 → 某条边漏了，图标就成了一个方框；
 *   - 纯 CSS 图标在 flex 里 → 被压扁成椭圆。
 * 这些只有渲染出来才看得见，所以照 `ui-map.mjs` 的同一套办法做静态快照。
 *
 * ## 为什么直接读 WXSS 而不是另写一份 CSS
 *
 * 同 `wxss-preview.mjs` 的说明：手抄一份 CSS 去画图，验的只是
 * 「我以为写成了什么样」，抄的时候会下意识把问题抄对。
 *
 * ## 与真机的差异（截图不能证明的事）
 *
 *   - `<image>` 的 `mode="aspectFit"` 在浏览器里是 `object-fit`，等价；
 *   - 微信**胶囊按钮**在浏览器里不存在。这里按 iPhone 类的真机几何
 *     （状态栏 44px、胶囊高 32px、上边距 4px）把导航栏的 padding 算好，
 *     于是能看到「标题与方点阵是否让开了胶囊的位置」；
 *   - `<map>` 原生组件看不到，本脚本不渲染地图页。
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
const publishWxss = readWxss("pages/publish/index.wxss");
const nfcWxss = readWxss("pages/nfc/index.wxss");
const meWxss = readWxss("pages/me/index.wxss");
const navbarWxss = readWxss("components/app-navbar/index.wxss");
const tabbarWxss = readWxss("components/app-tabbar/index.wxss");
const cardWxss = readWxss("components/item-card/index.wxss");
/*
 * 图标样式。
 *
 * app.wxss 里有一句 `@import "styles/icons.wxss"`，但 `readWxss` 只读文件本身、
 * **不展开 @import**，所以这里必须单独读一次，否则预览里的图标全是空方块。
 * （这正好也说明：预览能不能看到图标，取决于有没有把这份样式喂进去。）
 */
const iconsWxss = readWxss("styles/icons.wxss");

const ASSETS = "../../apps/miniapp/miniprogram/assets";

/**
 * 内联的导航栏几何。
 *
 * 组件在真机上从 `wx.getWindowInfo()` 与 `wx.getMenuButtonBoundingClientRect()`
 * 读出这些值；浏览器里没有这两个接口，所以按 iPhone 类机型写死：
 * 状态栏 44px、胶囊高 32px、胶囊上边 48px（即上边距 4px）、胶囊宽 87px。
 * 于是 `barHeight = 32 + 4*2 = 40px`、`capsuleWidth = 375 - 288 = 87px`。
 */
const NAV_STYLE =
  "padding-top: 44px; padding-right: 87px;";
const NAV_BAR_STYLE = "height: 40px;";

/**
 * 导航栏。
 *
 * 图标不再是「结构 + WXSS 画的形状」，而是**真实的图标类**
 * （`icon-search-white` 等，来自 styles/icons.wxss）：图形与颜色都在
 * data URI 里，HTML 侧只需要那个类名 —— 与真机上完全一致，
 * 不需要（也不应该）在预览里另画一份。
 */
function navbar({ title, left, more = false }) {
  return `
    <div class="app-navbar" style="${NAV_STYLE}">
      <div class="app-navbar__bar" style="${NAV_BAR_STYLE}">
        <button class="app-navbar__left">
          <view class="icon-${left}-white"></view>
        </button>
        <text class="app-navbar__title">${title}</text>
        ${
          more
            ? `<button class="app-navbar__more">
                 <view class="icon-more-white"></view>
               </button>`
            : ""
        }
      </div>
    </div>
  `;
}

/**
 * 底部导航。
 *
 * `.app-tabbar__inner` 这一层**不能漏**：五项之所以横排，靠的就是它上面的
 * `grid-template-columns: repeat(5, ...)`。漏掉它，五个按钮会竖向堆成一列、
 * 整条导航变成页面中段一块透明区域 —— 这正是第一次截图里出现过的假象，
 * 差点被当成「代码写错了」去改样式。
 *
 * 图标与真机同一套：未选中 `soft` 色版、选中 `accent` 色版。
 * 颜色只能靠换类名（背景图里 `currentColor` 不生效），预览也照这个来，
 * 否则预览看起来对了、真机却是另一个颜色。
 */
function tabbar(active) {
  const items = [
    ["search", "检索", "home"],
    ["map", "地图", "map"],
    ["publish", "发布", "publish"],
    ["nfc", "NFC", "nfc"],
    ["me", "我的", "me"]
  ];
  return `
    <div class="app-tabbar">
      <div class="app-tabbar__inner">
        ${items
          .map(([kind, label, key]) => {
            const isPrimary = kind === "publish";
            const isActive = key === active;
            const cls = [
              "app-tabbar__item",
              isPrimary ? "app-tabbar__item--primary" : "",
              isActive ? "is-active" : ""
            ]
              .filter(Boolean)
              .join(" ");
            const glyph = isPrimary
              ? `<view class="app-tabbar__plus">
                   <view class="icon-publish-white"></view>
                 </view>`
              : `<view class="app-tabbar__icon app-tabbar__icon icon-${kind}-${
                  isActive ? "accent" : "soft"
                }"></view>`;
            return `<button class="${cls}">${glyph}<text class="app-tabbar__label">${label}</text></button>`;
          })
          .join("")}
      </div>
    </div>
  `;
}

/** 一条代表性的信息卡（结构照 item-card 的 WXML）。 */
function itemCard({ type, typeLabel, glyph, category, status, statusClass, title, description, location, time }) {
  return `
    <div class="item-card item-card--${type}">
      <div class="item-card__stub">
        <text class="item-card__glyph">${glyph}</text>
        <text class="item-card__type">${typeLabel}</text>
      </div>
      <div class="item-card__body">
        <div class="item-card__meta">
          <text>${category}</text>
          <text class="status-chip ${statusClass}">${status}</text>
        </div>
        <text class="item-card__title">${title}</text>
        <text class="item-card__description">${description}</text>
        <div class="item-card__footer">
          <div class="item-card__place">
            <text class="item-card__pin">◆</text>
            <text class="item-card__location">${location}</text>
          </div>
          <div class="item-card__aside"><text>${time}</text></div>
        </div>
      </div>
    </div>
  `;
}

/** 首页：导航栏 + 紫色头部 + 检索卡 + 信息卡 + 底部导航。 */
function homePage() {
  return `
    <div class="page-wrap">
      ${navbar({ title: "沐沐寻物", left: "search", more: true })}

      <div class="hero">
        <div class="hero__ripple"></div>
        <image class="hero__mascot" src="${ASSETS}/mascot-mumu.png"></image>
        <div class="hero__brand">
          <text class="hero__tag">TSINGHUA · LOST & FOUND</text>
          <text class="hero__name">宝贝回家</text>
          <text class="hero__subname">清华校园失物招领</text>
        </div>
        <button class="button hero__cta">
          <view class="icon-publish-ink hero__cta-icon"></view><text>发布信息</text>
        </button>
      </div>

      <div class="shell home-content">
        <div class="search-card card">
          <div class="search-card__label">
            <text class="eyebrow">TSINGHUA · PUBLIC BOARD</text>
            <text>检索公开信息</text>
          </div>
          <div class="search-box">
            <view class="search-box__lens icon-search-soft"></view>
            <input class="search-box__input" placeholder="物品、描述或地点">
            <button class="search-box__submit">检索</button>
          </div>
          <div class="search-actions">
            <button class="button button--compact button--ai">AI 语义搜索</button>
            <button class="button button--compact button--secondary">更多筛选</button>
          </div>
          <div class="type-tabs">
            <button class="type-tab is-active">全部</button>
            <button class="type-tab">寻物</button>
            <button class="type-tab">招领</button>
          </div>

          <div class="near-block">
            <div class="near-head">
              <text class="near-head__label">看看附近</text>
              <div class="near-toggle">
                <text class="near-toggle__dot"></text>
                <text>用我的位置</text>
              </div>
            </div>
            <div class="landmark-chips landmark-chips--near">
              ${["二校门", "一教", "六教", "图书馆", "紫荆操场", "桃李园"]
                .map((name) => `<button class="landmark-chip">${name}附近</button>`)
                .join("")}
            </div>
          </div>
        </div>

        <div class="list-head">
          <text>公开信息</text>
          <text>共 2 条</text>
        </div>

        ${itemCard({
          type: "lost",
          typeLabel: "寻物",
          glyph: "寻",
          category: "证件卡片",
          status: "进行中",
          statusClass: "status-chip--open",
          title: "学生证丢失（紫色卡套）",
          description: "在第六教学楼附近发现遗失，卡套内有校园卡与公交卡，归还必谢。",
          location: "第六教学楼",
          time: "2 小时前"
        })}

        ${itemCard({
          type: "found",
          typeLabel: "招领",
          glyph: "招",
          category: "数码配件",
          status: "已有联系",
          statusClass: "status-chip--contacted",
          title: "拾到一副白色无线耳机",
          description: "在图书馆北馆三层自习区捡到，充电盒背面有一道浅痕。",
          location: "图书馆北馆",
          time: "今天 09:20"
        })}
      </div>

      ${tabbar("home")}
    </div>
  `;
}

/** 发布页：导航栏 + 紫色头部 + 白卡 + 类型选择 + 字段 + 提交 + 底部导航。 */
function publishPage() {
  const field = (label, value, hint = "") => `
    <div class="field">
      <text class="field__label">${label}</text>
      <div class="control"><text>${value}</text><text class="picker-control__arrow">›</text></div>
      ${hint ? `<text class="field__hint">${hint}</text>` : ""}
    </div>
  `;
  return `
    <div class="page-wrap">
      ${navbar({ title: "发布", left: "home", more: true })}

      <div class="publish-hero">
        <text class="publish-hero__title">发布公开信息</text>
        <text class="publish-hero__copy">清晰描述，便于辨认与联系。联系方式不会公开显示。</text>
      </div>

      <div class="shell publish-content">
        <div class="publish-card card">
          <div class="field">
            <text class="field__label">信息类型</text>
            <div class="type-choice">
              <button class="type-choice__item is-selected">
                <view class="type-choice__glyph icon-search-ink"></view>
                <text class="type-choice__label">寻物</text>
                <text class="type-choice__sub">我丢了东西</text>
              </button>
              <button class="type-choice__item">
                <view class="type-choice__glyph icon-tag-ink"></view>
                <text class="type-choice__label">招领</text>
                <text class="type-choice__sub">我拾到了物品</text>
              </button>
            </div>
          </div>

          ${field("物品名称", "学生证")}
          ${field("类别", "证件卡片")}
          ${field("地点", "第六教学楼")}

          <div class="field">
            <text class="field__label">参考图片（最多 3 张，可选）</text>
            <div class="photo-grid">
              <div class="photo-actions">
                <button class="photo-action">
                  <view class="photo-action__glyph icon-camera-ink"></view><text class="photo-action__text">拍照</text>
                </button>
                <button class="photo-action">
                  <view class="photo-action__glyph icon-album-ink"></view><text class="photo-action__text">相册</text>
                </button>
                <button class="photo-action">
                  <view class="photo-action__glyph icon-publish-ink"></view><text class="photo-action__text">补充图片</text>
                </button>
              </div>
            </div>
            <text class="field__hint">图片用于补充公开线索，不代表系统已核验物品归属。</text>
          </div>

          <button class="button button--primary submit-button">发布公开信息</button>
        </div>

        <div class="notice publish-boundary">
          <text class="publish-boundary__title">发布边界</text>
          <text>请勿公开证件号码、住址等敏感信息。联系方式只在物主确认申请后展示。</text>
        </div>
      </div>

      ${tabbar("publish")}
    </div>
  `;
}

/** NFC 页：导航栏 + 紫色头部 + 两张物品卡（含图标动作）。 */
function nfcPage() {
  const action = (iconName, label, dangerIcon = "") => `
    <button class="asset-action">
      <view class="asset-action__icon ${dangerIcon || iconName}"></view>
      <text class="asset-action__label">${label}</text>
    </button>
  `;
  const card = (name, category, statusText, statusKey, description, write, actions) => `
    <div class="asset-card card">
      <div class="asset-card__head">
        <div class="asset-card__placeholder"><view class="asset-card__tag icon-tag-accent"></view></div>
        <div class="asset-card__heading">
          <text class="asset-card__name">${name}</text>
          <text class="asset-card__category">${category}</text>
        </div>
        <text class="asset-status asset-status--${statusKey}">${statusText}</text>
      </div>
      <text class="asset-card__description">${description}</text>
      <div class="asset-card__write">${write}</div>
      <div class="asset-actions">${actions}</div>
      <div class="found-block">
        <div class="found-block__title"><text>关联招领信息</text><text>1 条</text></div>
        <button class="found-item">
          <div>
            <text class="found-item__title">拾到一部紫色卡套学生证</text>
            <text class="found-item__meta">第六教学楼 · 2026-12-08 14:20</text>
          </div>
          <text class="found-item__status">进行中 →</text>
        </button>
      </div>
    </div>
  `;

  return `
    <div class="page-wrap">
      ${navbar({ title: "NFC", left: "home", more: true })}

      <div class="nfc-hero">
        <text class="nfc-hero__title">NFC 物品管理</text>
        <text class="nfc-hero__copy">碰一碰，进入预填招领页</text>
        <div class="nfc-hero__actions">
          <button class="button nfc-hero__primary">
            <view class="icon-publish-ink nfc-hero__plus"></view><text>录入 NFC 物品</text>
          </button>
          <button class="button nfc-hero__secondary"><text>读取一张标签</text></button>
        </div>
      </div>

      <div class="shell nfc-content">
        ${card(
          "紫色卡套学生证",
          "证件卡片",
          "使用中",
          "active",
          "卡套为深紫色，正面有清华校徽图案，内有校园卡与一张公交卡。",
          "<text>标签已写入</text><text>最近写入 2026-12-08 15:02</text>",
            action("icon-edit-ink", "编辑") +
            action("icon-rewrite-ink", "重写") +
            action("icon-status-ink", "状态") +
            action("icon-preview-ink", "预览") +
            action("", "解绑", "icon-unbind-danger")
        )}

        <div class="notice nfc-note">
          标签里只保存一串随机凭证（物品 id），不保存物主姓名或联系方式；物品信息存在服务器上，你改名或改描述都不用重写标签。请勿在公开特征中写入证件号码、住址等敏感信息。
        </div>
      </div>

      ${tabbar("nfc")}
    </div>
  `;
}

/** 我的页：导航栏 + 紫色头部 + 身份卡 + 接口卡 + 分段控件 + 空状态。 */
function mePage() {
  return `
    <div class="page-wrap">
      ${navbar({ title: "我的", left: "home", more: true })}

      <div class="me-header">
        <text class="me-header__title">我的记录</text>
        <text class="me-header__copy">当前设备临时身份</text>
      </div>

      <div class="shell me-content">
        <div class="identity-card">
          <div>
            <text class="identity-card__label">临时身份</text>
            <text class="identity-card__value">MU-7F3A2C</text>
          </div>
          <div class="identity-card__stats">
            <text>0</text><text>发布</text><text>0</text><text>收到申请</text>
          </div>
        </div>

        <div class="link-check link-check--ok">
          <div class="link-check__row">
            <text class="link-check__label">接口地址</text>
            <text class="link-check__state">连接正常</text>
          </div>
          <text class="link-check__url">https://guixun.example.com/api</text>
          <text class="link-check__detail">服务端 200，耗时 82ms</text>
          <div class="link-check__actions">
            <button class="link-check__button">重新检测</button>
            <button class="link-check__button">复制地址</button>
          </div>
        </div>

        <div class="record-tabs">
          <button class="record-tab is-active">我的发布<text>0</text></button>
          <button class="record-tab">我的申请<text>0</text></button>
        </div>

        <div class="mine-empty">
          <div class="empty-state">
            <text class="empty-state__title">还没有发布记录</text>
            <text>用当前身份发布的信息会出现在这里，只有你能看到申请人的联系方式。</text>
          </div>
        </div>
      </div>

      ${tabbar("me")}
    </div>
  `;
}

const outDir = path.join(repoRoot, "frontend-qa", "mockup");

/*
 * 每页的样式组合。
 * `iconsWxss` 必须在里面：它承载全部图标（data URI 背景图），
 * 而且 `app.wxss` 里的 `@import` 不会被 `readWxss` 展开。
 *
 * 另外这条规则和真机一致：`app-navbar` 是 `app.wxss` 里 `@import` 组件样式的，
 * 所以这里显式把 navbarWxss / tabbarWxss 各自加上。
 */
const homeCss = [
  globalTokens(appWxss),
  iconsWxss,
  navbarWxss,
  homeWxss,
  cardWxss,
  tabbarWxss
];
const publishCss = [
  globalTokens(appWxss),
  iconsWxss,
  navbarWxss,
  publishWxss,
  tabbarWxss
];
const nfcCss = [
  globalTokens(appWxss),
  iconsWxss,
  navbarWxss,
  nfcWxss,
  tabbarWxss
];
const meCss = [
  globalTokens(appWxss),
  iconsWxss,
  navbarWxss,
  meWxss,
  tabbarWxss
];

writePages(outDir, {
  "01-home": { title: "首页 · 检索", css: homeCss, snippet: homePage() },
  "02-publish": { title: "发布", css: publishCss, snippet: publishPage() },
  "03-nfc": { title: "NFC", css: nfcCss, snippet: nfcPage() },
  "04-me": { title: "我的", css: meCss, snippet: mePage() }
});

console.log(`\n  输出目录：${path.relative(repoRoot, outDir)}`);
