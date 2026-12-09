/**
 * 设计令牌的唯一读取入口：直接从 `apps/miniapp/miniprogram/app.wxss` 解析。
 *
 * ## 为什么不是写死一份副本
 *
 * 对比度检查脚本原先各自维护了一份 token 副本，注释里写着「下面会断言它们与
 * 文件一致」—— **而那个断言从来没有实现**。于是副本可以静默漂移：
 * 改了 app.wxss 里的紫色，脚本仍然拿旧值算出一堆「达标」，
 * 而屏幕上其实是另一组颜色。这比没有检查更危险，因为它给的是虚假的放心。
 *
 * 现在从文件解析，两者必然一致。
 *
 * ## 为什么只解析 `--名字: #十六进制`
 *
 * 对比度计算需要的是**具体的十六进制值**，而 `rgba(...)`、`var(...)`
 * 这类值参与不了运算。所以本模块只收集十六进制 token，并在 `readTokens`
 * 里要求调用方列出它需要的名字 —— 缺一个就立刻报错，
 * 而不是让 `undefined` 流进计算、算出 NaN 还显示成通过。
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");

export const APP_WXSS = path.join(
  repoRoot,
  "apps",
  "miniapp",
  "miniprogram",
  "app.wxss"
);

/**
 * 解析 `page { ... }` 里的 `--token: #rrggbb` 声明。
 *
 * 注释先整体去掉再匹配：否则注释里出现的示例色值会被当成真声明
 * （app.wxss 的注释里就写着好几个颜色）。
 */
export function readTokens(file = APP_WXSS) {
  const css = readFileSync(file, "utf8");
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const tokens = {};
  for (const match of body.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g)) {
    tokens[match[1]] = match[2].toLowerCase();
  }
  return tokens;
}

/**
 * 取指定的一组令牌，缺任何一个就抛错。
 *
 * @param {string[]} names 需要的令牌名（含 `--` 前缀）
 * @returns {Record<string, string>} 名字 → 十六进制值
 */
export function requireTokens(names, file = APP_WXSS) {
  const all = readTokens(file);
  const missing = names.filter((name) => !all[name]);
  if (missing.length > 0) {
    throw new Error(
      `${path.relative(repoRoot, file)} 里找不到这些令牌：${missing.join("、")}。` +
        `对比度检查不能拿 undefined 去算 —— 先确认令牌名是否改过。`
    );
  }
  return Object.fromEntries(names.map((name) => [name, all[name]]));
}

/* ---------------------------------------------------------------- */
/* 对比度工具                                                        */
/* ---------------------------------------------------------------- */

/** WCAG 相对亮度。 */
export function relativeLuminance([r, g, b]) {
  const channel = (value) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function hexToRgb(hex) {
  const clean = hex.replace("#", "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16)
  ];
}

/** WCAG 对比度。 */
export function contrast(foreground, background) {
  const a = relativeLuminance(hexToRgb(foreground));
  const b = relativeLuminance(hexToRgb(background));
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

/** 把前景色按 alpha 叠到背景色上，返回合成后的十六进制色。 */
export function composite(foreground, alpha, background) {
  const fg = hexToRgb(foreground);
  const bg = hexToRgb(background);
  const mixed = fg.map((c, i) => Math.round(c * alpha + bg[i] * (1 - alpha)));
  return `#${mixed.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

/** 校验一条「前景 / 背景 / 下限」的组合，返回结果对象。 */
export function verify(fg, bg, min) {
  const value = contrast(fg, bg);
  return { fg, bg, min, value, ok: value >= min };
}
