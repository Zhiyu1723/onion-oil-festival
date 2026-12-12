"""
把一份 Markdown 排成 A4 PDF，并报出实际页数。

## 为什么需要它

提交要求「单独的说明内容 ≤ 7 页」。页数不能靠「行数 ÷ 45」估 ——
中英文混排、代码块、表格、图片各自占的高度差别很大，估出来的数字既可能
把达标的说成超标，也可能反过来放过一份超长的说明。

这里用 Chromium 真实排版，再**数 PDF 里的页对象**，得到的是确定的数字。

用法：
    python scripts/md-to-pdf.py <输入.md> <输出.pdf> [--title 标题]

## 为什么自己写一个极简 Markdown 解析

环境里没有 pandoc / markdown 库，而说明书只用得到标题、段落、列表、表格、
代码块、行内代码这几样。装一个库反而引入版本漂移的风险；
这里的子集是**够用即止**，遇到不认识的语法会原样当段落输出（不会静默吞掉内容）。
"""
import html
import pathlib
import re
import sys

CSS = """
@page { size: A4; margin: 16mm 15mm; }
* { box-sizing: border-box; }
body {
  font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
  /*
   * 字号是量出来的，不是随手定的。
   *
   * 提交要求说明内容不超过 7 页，而页数对排版参数**很敏感**：10.2pt 时
   * 交付清单的正文是 1018px，比一页的容量（实测约 1000px）多出十几像素 ——
   * 于是多出一页，而那一页只有最后一段。10pt 时仍差一点，9.6pt 稳落一页。
   *
   * 顺带把 README 从 5 页压到 4 页。中文 9.6pt 在 A4 上正文约 47 行/页，
   * 仍然舒适；与其删掉有用内容去迁就排版，不如把字号调小半档。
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
 * 分页规则。不加时，标题会被留在上一页最底部、正文全跑到下一页页首，
 * 白白多吃一页。`break-after: avoid` 让标题与它的正文待在一起。
 *
 * 但**不要**给 `pre` / `table` 加 `break-inside: avoid`：它们动辄
 * 100～300px 高，一旦不能拆，就会被整体推到下一页，在上一页留下一大片空白 ——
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
"""


def inline(text: str) -> str:
    """行内语法：先转义，再还原我们支持的标记。"""
    out = html.escape(text)
    out = re.sub(r"`([^`]+)`", r"<code>\1</code>", out)
    out = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", out)
    out = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"<em>\1</em>", out)
    out = re.sub(r"!\[([^\]]*)\]\(([^)]+)\)", r'<img alt="\1" src="\2">', out)
    out = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r'<a href="\2">\1</a>', out)
    return out


def convert(md: str) -> str:
    lines = md.splitlines()
    out: list[str] = []
    i = 0
    while i < len(lines):
        line = lines[i]

        # 围栏代码块
        if line.strip().startswith("```"):
            lang = line.strip()[3:]
            buf = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith("```"):
                buf.append(lines[i])
                i += 1
            i += 1
            body = html.escape("\n".join(buf))
            out.append(f'<pre><code data-lang="{html.escape(lang)}">{body}</code></pre>')
            continue

        # 表格：| a | b | 后跟 |---|---|
        if line.strip().startswith("|") and i + 1 < len(lines) and re.match(
            r"^\s*\|[\s:|-]+\|\s*$", lines[i + 1]
        ):
            header = [c.strip() for c in line.strip().strip("|").split("|")]
            i += 2
            rows = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                rows.append([c.strip() for c in lines[i].strip().strip("|").split("|")])
                i += 1
            th = "".join(f"<th>{inline(c)}</th>" for c in header)
            tr = "".join(
                "<tr>" + "".join(f"<td>{inline(c)}</td>" for c in r) + "</tr>" for r in rows
            )
            out.append(f"<table><thead><tr>{th}</tr></thead><tbody>{tr}</tbody></table>")
            continue

        m = re.match(r"^(#{1,4})\s+(.*)$", line)
        if m:
            level = len(m.group(1))
            out.append(f"<h{level}>{inline(m.group(2))}</h{level}>")
            i += 1
            continue

        if re.match(r"^\s*([-*_])\s*\1\s*\1", line):
            out.append("<hr>")
            i += 1
            continue

        if line.strip().startswith(">"):
            buf = []
            while i < len(lines) and lines[i].strip().startswith(">"):
                buf.append(lines[i].strip().lstrip(">").strip())
                i += 1
            out.append(f"<blockquote>{inline(' '.join(buf))}</blockquote>")
            continue

        # 列表（连续同类项合成一个 ul/ol）
        if re.match(r"^\s*([-*+]|\d+\.)\s+", line):
            ordered = bool(re.match(r"^\s*\d+\.\s+", line))
            items = []
            while i < len(lines) and re.match(r"^\s*([-*+]|\d+\.)\s+", lines[i]):
                text = re.sub(r"^\s*([-*+]|\d+\.)\s+", "", lines[i])
                # 续行（缩进的下一行）并入当前项
                i += 1
                while (
                    i < len(lines)
                    and lines[i].strip()
                    and not re.match(r"^\s*([-*+]|\d+\.)\s+", lines[i])
                    and lines[i].startswith(("  ", "\t"))
                ):
                    text += " " + lines[i].strip()
                    i += 1
                items.append(f"<li>{inline(text)}</li>")
            tag = "ol" if ordered else "ul"
            out.append(f"<{tag}>" + "".join(items) + f"</{tag}>")
            continue

        if not line.strip():
            i += 1
            continue

        # 普通段落：吃到空行为止
        buf = [line]
        i += 1
        while i < len(lines) and lines[i].strip() and not re.match(
            r"^(#{1,4}\s|\s*([-*+]|\d+\.)\s|>|\||\s*```)", lines[i]
        ):
            buf.append(lines[i])
            i += 1
        out.append(f"<p>{inline(' '.join(x.strip() for x in buf))}</p>")

    return "\n".join(out)


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if len(args) < 2:
        print(__doc__)
        return 2
    src, dst = pathlib.Path(args[0]), pathlib.Path(args[1])
    title = src.stem

    md = src.read_text(encoding="utf-8")
    body = convert(md)
    page = (
        "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'>"
        f"<title>{html.escape(title)}</title><style>{CSS}</style></head>"
        f"<body>{body}</body></html>"
    )

    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = p.chromium.launch()
        pg = browser.new_page(viewport={"width": 794, "height": 1123})
        pg.set_content(page, wait_until="load")

        # 量一下正文实际占比，用来判断「还有多少空间可以加内容」。
        #
        # 注意 capacity 是**实测标定**出来的，不要用 A4 尺寸去推：
        # A4 减上下 16mm 页边距按 96dpi 换算应当得到约 1000px，
        # 但实测这个渲染环境里一页只装得下约 900px 正文
        # （标定方法：把交付清单逐步截短，893px → 1 页、964px → 2 页；
        # 用灰块标定会得到偏大的 1004px，不可靠 —— 元素边距与行盒不占满）。
        # 这里的数字只用于显示，不影响出 PDF 的结果。
        metrics = pg.evaluate(
            """() => {
              const body = document.body;
              const last = [...body.children].pop();
              return {
                height: body.getBoundingClientRect().height,
                lastBottom: last ? last.getBoundingClientRect().bottom : 0,
                lastTag: last ? last.tagName : ""
              };
            }"""
        )
        capacity = 900.0
        used = metrics["height"] / capacity
        print(
            f"  正文高 {metrics['height']:.0f}px ≈ {used:.2f} 页"
            f"（实测一页约 {capacity:.0f}px，末元素 <{metrics['lastTag']}> 底边 {metrics['lastBottom']:.0f}px）"
        )

        pg.pdf(
            path=str(dst),
            format="A4",
            print_background=True,
            margin={"top": "16mm", "bottom": "16mm", "left": "15mm", "right": "15mm"},
        )
        browser.close()

    # 数 PDF 的页对象：/Type /Page（不是 /Pages）
    raw = dst.read_bytes()
    pages = len(re.findall(rb"/Type\s*/Page[^s]", raw))
    size_kb = len(raw) / 1024
    print(f"  {src.name}  →  {dst.name}")
    print(f"  实际页数：{pages} 页      文件大小：{size_kb:.1f} KB")
    if pages > 7:
        print(f"  ★ 超过 7 页限制（多 {pages - 7} 页）")
        return 1
    print(f"  余量：{7 - pages} 页")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
