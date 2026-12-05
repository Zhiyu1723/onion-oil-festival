/**
 * WXSS 渲染核验的公共设施：读真实样式、做 rpx→px 换算、组装页面。
 *
 * ## 为什么直接读 WXSS 而不是另写一份 CSS
 *
 * 手抄一份 CSS 去画图，验的只是「我以为写成了什么样」。抄的时候会下意识
 * 把不合理的部分「抄对」，而真实文件里的问题（写错的属性、被覆盖的规则、
 * 缺的 min-width）一个都验不出来。所以一律**真读文件**。
 *
 * ## rpx → px
 *
 * 375px 视口下 750rpx = 375px，系数 0.5。抄错这个比值会让所有间距和字号
 * 失真一半，进而把「其实没问题」的界面看成有问题。
 *
 * ## 这**不**是小程序渲染
 *
 * `<map>` 在真机上是原生组件，Chromium 里只能用一个近似块示意位置与尺寸，
 * 看不到真实地图瓦片，也看不到原生图钉的渲染。图钉这里用**真图片**贴上去，
 * 至少形状与颜色是真的。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const repoRoot = path.resolve(import.meta.dirname, "..");
export const miniappDir = path.join(repoRoot, "apps", "miniapp", "miniprogram");

/** rpx → px。375px 视口下 750rpx = 375px，所以系数是 0.5。 */
export function rpxToPx(css) {
  return css.replace(/(-?\d+(?:\.\d+)?)rpx/g, (_match, value) => {
    const px = Number.parseFloat(value) * 0.5;
    // 保留两位并去掉多余的 0，避免生成 12.00px 这种噪声。
    return `${Number.parseFloat(px.toFixed(2))}px`;
  });
}

/** 读一个 WXSS 文件并做单位换算。 */
export function readWxss(relativePath) {
  const css = readFileSync(path.join(miniappDir, relativePath), "utf8");
  return rpxToPx(css);
}

/**
 * app.wxss 里的变量定义在 `page { ... }` 上。
 * HTML 里没有 page 这个元素，变量必须搬到 :root 才生效。
 */
export function globalTokens(appWxss) {
  const match = /page\s*\{([^}]*)\}/.exec(appWxss);
  const vars = match ? match[1] : "";
  return `
    :root { ${vars} }
    ${appWxss.replace(/page\s*\{[^}]*\}/, "")}
  `;
}

export const pageBase = `
  html, body { width: 375px; margin: 0; }
  body {
    background: var(--paper);
    color: var(--ink);
    font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  * { box-sizing: border-box; }
`;

/**
 * 补上小程序内置元素的默认行为。
 *
 * `view`/`text` 在小程序里有默认 display；`button` 的原生样式在小程序里
 * 默认带边框，`button::after` 那条线要去掉。不补这些，截出来的按钮会是
 * Chromium 的默认外观，与真机完全不同。
 */
export const elementDefaults = `
  view { display: block; }
  text { display: inline; }
  button { font-family: inherit; border: none; background: none; padding: 0;
           margin: 0; line-height: normal; }
  button::after { border: none; }
`;

/**
 * 组装一个页面。
 *
 * `wx:if` 之类的条件在静态快照里没有意义，直接按「显示」渲染，
 * 这样能看到默认状态下看不到的部分。
 */
export function page({ title, snippet, css = [], extraCss = "" }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=375,initial-scale=1">
<title>${title}</title>
<style>
${pageBase}
${css.join("\n")}
${extraCss}
${elementDefaults}
</style>
</head>
<body>
${snippet}
</body>
</html>
`;
}

/** 写出若干页面，返回生成的文件路径。 */
export function writePages(outDir, pages) {
  mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const [name, spec] of Object.entries(pages)) {
    const file = path.join(outDir, `${name}.html`);
    writeFileSync(file, page(spec), "utf8");
    written.push(file);
  }
  return written;
}
