/**
 * 把 Lucide 的 SVG 图标生成为小程序可用的 WXSS 与 WXML 片段。
 *
 * ## 为什么换掉手画的图标
 *
 * 之前导航栏与底部导航的图标是用 `border` + `transform` 拼出来的几何形状
 * （圆环当放大镜、旋转矩形当屋顶……）。这种做法**每个形状都得自己试**，
 * 而且很容易只差一点点就完全不成立：
 *   - 放大镜少了斜柄，就只是一个圆圈；
 *   - 屋顶的旋转角度差一点，房子就成了五边形；
 *   - 点阵四个点的间距没算好，就糊成一团。
 * 真实渲染器截图一看就发现导航栏与底部导航的图标**基本都不对**。
 *
 * ## 为什么是 Lucide
 *
 * 选它有三个具体理由，不是随手挑的：
 *   1. **网格统一**：全部在 24×24 上画，描边 2、圆角端点。小尺寸下不会
 *      出现某个图标比别的粗一圈的情况 —— 混搭不同图标库最常见的就是这个毛病。
 *   2. **本身就是细线风格**：设计稿要细线图标，Lucide 的默认风格正好是；
 *      不像实心图标库要自己减重。
 *   3. **路径是手绘优化过的**：一个放大镜由「一段斜柄 + 一个圆」两条图元组成，
 *      而不是一段贝塞尔近似 —— 缩到 18px 仍然干净。
 *
 * ## 怎么进到小程序里
 *
 * 小程序里可靠的载体是**背景图**：`background-image` 用 data URI 内联 SVG。
 *   - 不额外增加网络请求，也不多一个文件；
 *   - 颜色由 data URI 里的 `stroke`/`fill` 决定，所以按用途生成几个色版
 *     （白 / 紫 / 深紫 / 危险红 / 灰），不再依赖 `currentColor`
 *     （`currentColor` 在背景图里不生效）。
 *
 * 运行：`node scripts/icons-build.mjs`
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");
const outDir = path.join(repoRoot, "apps", "miniapp", "miniprogram", "styles");

/**
 * 图标源文件所在目录。
 *
 * **源文件提交进仓库**（每个几百字节，16 个合计约 6 KB），生成脚本只读本地文件：
 *   - 生成结果可复现，换机器、断网都一样；
 *   - 上游改版不会悄悄改变我们的图标；
 *   - 不需要在构建时访问网络（Node 的 fetch 在这台机器上连不上 unpkg，
 *     而 `curl.exe` 能通 —— 依赖网络构建迟早会踩到这个）。
 *
 * 需要新增图标时，用 curl 抓一次源文件再跑本脚本：
 *   curl -sSL -o apps/miniapp/miniprogram/assets/icons/lucide/<name>.svg \
 *     https://unpkg.com/lucide-static@0.525.0/icons/<name>.svg
 */
const SOURCE_DIR = path.join(
  repoRoot,
  "apps",
  "miniapp",
  "miniprogram",
  "assets",
  "icons",
  "lucide"
);

/**
 * 需要的图标。
 *
 * 名字左边是我们自己的语义名（WXSS 类名后缀），右边是 Lucide 的文件名。
 * 分开写是故意的：图标库改名或换库时，只需要动这一张表。
 */
const ICONS = {
  // —— 导航栏 ——
  search: "search",
  home: "house",
  back: "chevron-left",
  more: "ellipsis",
  // —— 底部导航 ——
  map: "map",
  nfc: "smartphone-nfc",
  me: "user",
  publish: "plus",
  // —— 发布页 ——
  location: "map-pin",
  camera: "camera",
  album: "image",
  // —— NFC 卡片动作 ——
  edit: "pencil",
  rewrite: "refresh-cw",
  status: "tag",
  preview: "eye",
  unbind: "link-2-off",
  // —— 其他 ——
  tag: "tag"
};

/**
 * 色版。
 *
 * 每个色版一个 CSS 后缀，取值来自 `app.wxss` 的 token（这里写死是因为
 * 背景图里的颜色无法用 `var()`）：
 */
const TINTS = {
  /** 紫色头部与主色块上的图标。 */
  white: "#ffffff",
  /** 白底上的图标。 */
  ink: "#24172f",
  /** 弱化的次要图标。 */
  soft: "#7a6b86",
  /** 强调色（选中态）。 */
  accent: "#660874",
  /** 破坏性动作（解绑）。 */
  danger: "#c0264a"
};

/**
 * 需要「额外填充」的图标。
 *
 * Lucide 的 `ellipsis`（导航栏的「更多」）三个点半径只有 1、描边 2，
 * 缩到 16px 时是三个**空心小圆环** —— 点阵该有的「点」的感觉没了，
 * 看起来像三个圈挤在一起。给它补上填充，变成实心点。
 *
 * 只对这一个图标开例外，而不是把所有图标都填起来：
 * 描边图元一旦被填充就会毁掉形状（放大镜会变成实心块）。
 */
const FILLED_ICONS = new Set(["more"]);

/** 取一个 Lucide 图标的内层图元（从仓库里的源文件读，不走网络）。 */
function readIcon(ours, lucideName) {
  const file = path.join(SOURCE_DIR, `${lucideName}.svg`);
  if (!existsSync(file)) {
    throw new Error(
      `缺少图标源文件 ${path.relative(repoRoot, file)}；` +
        `用 curl 抓一次再跑本脚本（见本文件顶部说明）`
    );
  }
  const text = readFileSync(file, "utf8");
  const match = /<svg[^>]*>([\s\S]*)<\/svg>/.exec(text);
  if (!match) {
    throw new Error(`${lucideName} 不是预期的 SVG 结构`);
  }
  /**
   * 给「需要填充」的图标补上填充色。
   *
   * 只在下面那张白名单里的图标会走到这里（见 FILLED_ICONS 的说明）：
   * 它的图元本来就是**点**，填空了才像点。补法是给每个自闭合图元加
   * `fill="__COLOR__"`，由 svgSource 换成真实颜色。
   * 描边图元一填就毁形状，所以绝不做成全局行为。
   */
  let body = match[1].replace(/\s+/g, " ");
  if (FILLED_ICONS.has(ours)) {
    body = body.replace(/ \/>/g, ' fill="__COLOR__" />');
  }

  /*
   * 关于 `fill` —— 这里有个**很容易做错**的地方：
   *
   * Lucide 绝大多数图元是纯描边（靠根标签上的 `fill="none"`），只有少数实心
   * 图元自带 `fill="currentColor"`。而**背景图里 currentColor 不生效**，
   * 会被当成无效值丢弃，那些点会整个消失。
   *
   * 所以必须给它们换成真实颜色。但**不能**在根标签上追加 `fill="<色>"` ——
   * 那会把所有描边图元也一起填实，症状是放大镜、房子这些本该是线条的图标
   * 变成实心块，而且很隐蔽（搜索框那个圆环会悄悄变成实心圆）。
   * 正确做法是替换成占位符，只让**本来就该填充**的图元拿到颜色。
   */
  return body
    .replace(/fill="currentColor"/g, 'fill="__COLOR__"')
    .replace(/ ?\/>/, " />")
    .trim();
}

/**
 * 把图元包成一份可内联的 SVG 源码。
 *
 * 根标签的 `fill="none"` 是**默认值**：描边图标不能被填充。
 * 需要填充的图元由 `readIcon` 换成 `fill="__COLOR__"`，在这里替换成真实颜色 ——
 * 也就是说填充只发生在**本来就该填充**的那些图元上。
 */
function svgSource(inner, color) {
  const body = inner.replace(/__COLOR__/g, color);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" ` +
    `viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" ` +
    `stroke-linecap="round" stroke-linejoin="round">${body}</svg>`
  );
}

/**
 * 生成一条 CSS 规则。
 *
 * 尺寸用 `em`：图标跟着所在容器的 **font-size** 缩放。
 * 于是「这个位置的图标要多大」只需要在容器上写一句 `font-size`，
 * 不用给每个图标类再加宽高 —— 调大小也只改一处。
 *
 * 注意 `font-size: 1em` 是必需的（不是冗余）：`em` 是相对**自身 font-size**
 * 计算的，不显式声明就会继承容器的字号，宽高又变成跟字号一样 —— 碰巧能用，
 * 但一旦有人给图标类本身设了字号就会错位。写死 1em 让语义明确：
 * 图标始终等于「容器的字号」。
 */
function rule(className, inner, color) {
  const svg = svgSource(inner, color);
  const base64 = Buffer.from(svg, "utf8").toString("base64");
  const uri = `data:image/svg+xml;base64,${base64}`;
  return `
.${className} {
  display: block;
  width: 1em;
  height: 1em;
  flex: none;
  font-size: 1em;
  background-image: url("${uri}");
  background-repeat: no-repeat;
  background-position: center;
  background-size: contain;
}`;
}

async function main() {
  const inner = {};
  for (const [ours, lucide] of Object.entries(ICONS)) {
    inner[ours] = readIcon(ours, lucide);
    process.stdout.write(`  ✓ ${ours} ← lucide/${lucide}\n`);
  }

  const chunks = [
    `/**
 * 图标（由 scripts/icons-build.mjs 生成，请勿手改）
 *
 * 来源：Lucide（ISC 许可），源文件在 assets/icons/lucide/。
 * 24×24 网格、2px 描边、圆角端点 —— 小尺寸下不会出现某个图标比别的粗一圈。
 *
 * 载体内联 SVG 的 data URI：不额外发网络请求，也不多一个文件。
 * 每个图标有若干**色版**（white / ink / soft / accent / danger）：
 * 背景图里 \`currentColor\` 不生效，所以按用途各生成一份。
 *
 * 尺寸用 \`em\`：图标跟着所在容器的字号缩放，同一个类放进不同位置
 * 不用再写一遍尺寸。
 */
`
  ];

  for (const [ours, body] of Object.entries(inner)) {
    for (const [tintName, color] of Object.entries(TINTS)) {
      const className = `icon-${ours}-${tintName}`;
      chunks.push(rule(className, body, color));
    }
  }

  const css = chunks.join("\n");
  mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, "icons.wxss");
  writeFileSync(outFile, css, "utf8");

  const size = Buffer.byteLength(css, "utf8");
  console.log(
    `\n  写出 ${path.relative(repoRoot, outFile)}：` +
      `${Object.keys(inner).length} 个图标 × ${Object.keys(TINTS).length} 色版` +
      ` = ${Object.keys(inner).length * Object.keys(TINTS).length} 条规则，` +
      `${(size / 1024).toFixed(1)} KB`
  );
}

await main();
