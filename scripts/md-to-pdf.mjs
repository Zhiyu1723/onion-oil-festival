/**
 * 把一份 Markdown 排成 A4 PDF，并报出实际页数。
 *
 * ## 为什么需要一个出 PDF 的脚本
 *
 * 提交要求「单独的说明内容 ≤ 7 页」。页数不能靠「行数 ÷ 45」估 ——
 * 中英文混排、代码块、表格各自占的高度差别很大，估出来的数字既可能把达标的
 * 说成超标，也可能反过来放过一份超长的说明。这里用真实排版引擎排版，
 * 再**数 PDF 里的页对象**，得到的是确定的数字。
 *
 * ## 为什么是 .mjs 而不是 .py
 *
 * 第一版是 Python（`md-to-pdf.py`），跑得通 —— 但只是在**我这台机器**上。
 * 这台机器的 `python` 其实指向应用商店的占位程序（exit 9009），真正的解释器
 * 在一个带版本号的用户目录里。于是 `npm run doc:pdf` 对别人直接失败。
 * 一个「用来验证页数」的脚本自己都不可复现，是自相矛盾的。
 *
 * 所以改成纯 Node：仓库本来就要求 Node 24+，PDF 交给**系统已装的 Chrome**
 * 用 `--headless --print-to-pdf` 输出，不引入任何依赖、不需要联网下载浏览器。
 *
 * 还有一个好处：不依赖 Playwright，也就不会出现「Playwright 自带的那份
 * Chromium 与系统 Chrome 分页不同」的偏差 —— 出 PDF 的和看 PDF 的是同一个引擎。
 *
 * 用法：
 *   node scripts/md-to-pdf.mjs <输入.md> <输出.pdf> [--title 标题] [--limit 7]
 *   node scripts/md-to-pdf.mjs <输入.md> --html      # 只输出 HTML 到 stdout
 *
 * 退出码：0 = 页数在限制内；1 = 超页；2 = 用法错误或环境问题。
 *
 * ## 为什么自己写一个极简 Markdown 解析
 *
 * 说明书只用得到标题、段落、列表、表格、代码块、行内代码这几样。装一个库
 * 反而引入版本漂移的风险；这里的子集**够用即止**，遇到不认识的语法会原样
 * 当段落输出（不会静默吞掉内容）。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const CSS = `
@page { size: A4; margin: 16mm 15mm; }
* { box-sizing: border-box; }
body {
  font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
  /*
   * 字号是量出来的，不是随手定的。
   *
   * 页数对排版参数很敏感：10.2pt 时交付清单的正文是 1018px，比一页的容量
   * 多出十几像素 —— 于是多出一页，而那一页只有最后一段。10pt 仍差一点，
   * 9.6pt 稳落一页，同时把 README 从 5 页压到 4 页。中文 9.6pt 在 A4 上
   * 正文约 47 行/页，仍然舒适；与其删掉有用内容去迁就排版，不如把字号调小半档。
   */
  font-size: 9.6pt;
  line-height: 1.6;
  color: #1c1c1e;
  margin: 0;
}
h1 { font-size: 17pt; margin: 0 0 4pt; letter-spacing: -0.01em; }
h2 {
  font-size: 12.6pt; margin: 15pt 0 5pt; padding-bottom: 2.5pt;
  border-bottom: 1.1pt solid #6b4a87;
}
h3 { font-size: 11pt; margin: 11pt 0 4pt; color: #4a3060; }
h4 { font-size: 10.2pt; margin: 9pt 0 3pt; color: #4a3060; }
p { margin: 0 0 5.5pt; }
ul, ol { margin: 0 0 5.5pt; padding-left: 16pt; }
li { margin: 0 0 2.2pt; }
/*
 * 分页规则。标题与它的正文必须待在一起，否则标题会留在上一页最底部、
 * 正文全跑到下一页页首，白白多吃一页。
 *
 * 但**不要**给 \`pre\` / \`table\` 加 \`break-inside: avoid\`：它们动辄
 * 100～300px 高，一旦不能拆就会被整体推到下一页，在上一页留下一大片空白 ——
 * 实测 README 因此从 4 页变成 5 页，而多出来的那页只有几行。代码块跨页
 * 并不影响阅读，让它自然拆开更省纸。
 */
h1, h2, h3, h4 { break-after: avoid; }
p, li { orphans: 2; widows: 2; }
table { break-inside: avoid; }
code {
  font-family: Consolas, "Cascadia Mono", monospace;
  font-size: 9pt;
  background: #f3eef7;
  padding: 0.6pt 3pt;
  border-radius: 2.5pt;
  color: #4a3060;
}
pre {
  background: #f7f4fb; border: 0.7pt solid #ddd0ea; border-radius: 3pt;
  padding: 6pt 8pt; margin: 0 0 6pt; overflow-wrap: anywhere;
}
pre code { background: none; padding: 0; font-size: 8.5pt; line-height: 1.45; color: #24172f; }
table { border-collapse: collapse; width: 100%; margin: 0 0 7pt; font-size: 9pt; }
th, td { border: 0.7pt solid #ddd0ea; padding: 3pt 5pt; text-align: left; vertical-align: top; }
th { background: #efe6f5; font-weight: 700; }
blockquote {
  margin: 0 0 6pt; padding: 4pt 8pt; border-left: 2.4pt solid #c3a6d8;
  background: #faf7fd; color: #5f4f70;
}
img { max-width: 100%; height: auto; }
hr { border: none; border-top: 0.7pt solid #ddd0ea; margin: 10pt 0; }
a { color: #6b4a87; text-decoration: none; }
`;

const escapeHtml = (text) =>
  String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** 行内语法：先转义，再还原我们支持的标记。 */
function inline(text) {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  out = out.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img alt="$1" src="$2">');
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
  return out;
}

function convert(md) {
  const lines = md.split(/\r?\n/);
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 围栏代码块
    if (line.trim().startsWith("```")) {
      const lang = line.trim().slice(3);
      const buf = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        buf.push(lines[i]);
        i += 1;
      }
      i += 1;
      out.push(
        `<pre><code data-lang="${escapeHtml(lang)}">${escapeHtml(buf.join("\n"))}</code></pre>`
      );
      continue;
    }

    // 表格：| a | b | 后跟 |---|---|
    if (line.trim().startsWith("|") && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? "")) {
      const header = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        rows.push(lines[i].trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
        i += 1;
      }
      const th = header.map((c) => `<th>${inline(c)}</th>`).join("");
      const tr = rows
        .map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`);
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^\s*([-*_])\s*\1\s*\1/.test(line)) {
      out.push("<hr>");
      i += 1;
      continue;
    }

    if (line.trim().startsWith(">")) {
      const buf = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        buf.push(lines[i].trim().replace(/^>\s?/, "").trim());
        i += 1;
      }
      out.push(`<blockquote>${inline(buf.join(" "))}</blockquote>`);
      continue;
    }

    // 列表（连续同类项合成一个 ul/ol）
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
        let text = lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, "");
        i += 1;
        // 续行（缩进的下一行）并入当前项
        while (
          i < lines.length &&
          lines[i].trim() &&
          !/^\s*([-*+]|\d+\.)\s+/.test(lines[i]) &&
          /^(\s{2,}|\t)/.test(lines[i])
        ) {
          text += ` ${lines[i].trim()}`;
          i += 1;
        }
        items.push(`<li>${inline(text)}</li>`);
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.join("")}</${tag}>`);
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 普通段落：吃到空行为止
    const buf = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s|\s*([-*+]|\d+\.)\s|>|\||\s*```)/.test(lines[i])
    ) {
      buf.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${inline(buf.map((x) => x.trim()).join(" "))}</p>`);
  }

  return out.join("\n");
}

/** 找系统里的 Chrome / Edge。不下载浏览器，只用已装的。 */
function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    path.join(process.env.LOCALAPPDATA ?? "", "Google\\Chrome\\Application\\chrome.exe"),
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  ];
  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? "";
}

/** 数 PDF 里的页对象。比任何估算都可靠。 */
function countPdfPages(pdfPath) {
  const raw = readFileSync(pdfPath);
  return (raw.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
}

function main() {
  const argv = process.argv.slice(2);
  const positional = argv.filter((a, i) => !a.startsWith("--") && !(i > 0 && argv[i - 1] === "--title"));
  const titleFlag = argv.indexOf("--title");
  const limitFlag = argv.indexOf("--limit");
  const pageLimit = limitFlag >= 0 ? Number(argv[limitFlag + 1]) : 7;

  if (positional.length < 1) {
    console.log("用法：node scripts/md-to-pdf.mjs <输入.md> <输出.pdf> [--title 标题] [--limit 7]");
    return 2;
  }
  const src = path.resolve(positional[0]);
  if (!existsSync(src)) {
    console.log(`  ★ 找不到输入文件：${src}`);
    return 2;
  }
  const md = readFileSync(src, "utf8");
  const body = convert(md);
  const title = titleFlag >= 0 && argv[titleFlag + 1] ? argv[titleFlag + 1] : path.basename(src, path.extname(src));
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(
    title
  )}</title><style>${CSS}</style></head><body>${body}</body></html>`;

  if (argv.includes("--html")) {
    process.stdout.write(html);
    return 0;
  }

  if (positional.length < 2) {
    console.log("  ★ 缺少输出路径");
    return 2;
  }
  const dst = path.resolve(positional[1]);

  const browser = findBrowser();
  if (!browser) {
    console.log("  ★ 找不到 Chrome / Edge，无法排版。可以设 CHROME_PATH 指向浏览器可执行文件。");
    return 2;
  }

  // 先落一份 HTML，让 Chrome 从文件读 —— 用 data: URL 会碰到长度上限。
  const workDir = mkdtempSync(path.join(os.tmpdir(), "guixun-md2pdf-"));
  const htmlPath = path.join(workDir, "doc.html");
  writeFileSync(htmlPath, html, "utf8");

  try {
    const result = spawnSync(
      browser,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        `--user-data-dir=${path.join(workDir, "profile")}`,
        "--no-pdf-header-footer",
        `--print-to-pdf=${dst}`,
        new URL(`file://${htmlPath.replace(/\\/g, "/")}`).href
      ],
      { stdio: "ignore", timeout: 120_000 }
    );
    if (!existsSync(dst)) {
      console.log(`  ★ 排版失败（Chrome 退出码 ${result.status ?? "无"}），没有生成 ${dst}`);
      return 2;
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  const pages = countPdfPages(dst);
  const sizeKb = statSync(dst).size / 1024;
  console.log(`  ${path.basename(src)}  →  ${path.basename(dst)}`);
  console.log(`    实际页数：${pages} 页      文件大小：${sizeKb.toFixed(1)} KB`);
  if (pages > pageLimit) {
    console.log(`    ★ 超出 ${pageLimit} 页上限，多 ${pages - pageLimit} 页`);
    return 1;
  }
  console.log(`    余量：${pageLimit - pages} 页`);
  return 0;
}

process.exit(main());
