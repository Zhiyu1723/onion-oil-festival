"""截图 frontend-qa/tsinghua/*.html，并对**真实渲染结果**做对比度检查。

## 为什么在渲染后查，而不是查源码
源码里的色值是十六进制字面量，但真实生效的颜色可能来自继承、系统色关键字
或叠加的半透明。直接读 `getComputedStyle` 拿到的是浏览器算完的结果，
才和用户在屏幕上看到的是同一个东西。

半透明色（iOS 的 `rgba(60,60,67,.60)`）要先把 alpha 与父层背景合成为实际色，
否则算出来的对比度是假的。这里按元素向上找第一个不透明的背景做合成。
"""

from __future__ import annotations

import json
import pathlib
import re
import sys

from PIL import Image
from playwright.sync_api import sync_playwright

repo_root = pathlib.Path(__file__).resolve().parent.parent
out_dir = repo_root / "frontend-qa" / "tsinghua"
variants = ["ts-ink", "ts-accent", "ts-seal"]
modes = ["light", "dark"]
LOGICAL_WIDTH = 375
SHOT_HEIGHT = 720


def parse_color(value: str) -> tuple[float, float, float, float] | None:
    """解析 rgb()/rgba()/#hex 为 (r,g,b,a)，r/g/b 为 0-255。"""
    if not value:
        return None
    m = re.match(r"rgba?\(([^)]+)\)", value)
    if m:
        parts = [p.strip() for p in m.group(1).replace("/", " ").split()]
        nums = []
        for p in parts[:4]:
            nums.append(float(p[:-1]) / 100 * 255 if p.endswith("%") else float(p))
        while len(nums) < 4:
            nums.append(1.0)
        return nums[0], nums[1], nums[2], nums[3]
    if value.startswith("#"):
        h = value.lstrip("#")
        if len(h) == 3:
            h = "".join(c * 2 for c in h)
        return (
            int(h[0:2], 16),
            int(h[2:4], 16),
            int(h[4:6], 16),
            1.0,
        )
    return None


def luminance(rgb: tuple[float, float, float]) -> float:
    def chan(c: float) -> float:
        c = c / 255
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

    return 0.2126 * chan(rgb[0]) + 0.7152 * chan(rgb[1]) + 0.0722 * chan(rgb[2])


def contrast(fg: tuple[float, float, float], bg: tuple[float, float, float]) -> float:
    a, b = luminance(fg), luminance(bg)
    hi, lo = (a, b) if a > b else (b, a)
    return (hi + 0.05) / (lo + 0.05)


CHECK_JS = """
() => {
  const out = [];
  const parse = (v) => {
    const m = String(v).match(/rgba?\\(([^)]+)\\)/);
    if (!m) return null;
    const p = m[1].split(',').map(s => parseFloat(s.trim()));
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  };
  const opaqueBg = (el) => {
    let node = el;
    while (node && node !== document.documentElement) {
      const bg = parse(getComputedStyle(node).backgroundColor);
      if (bg && bg[3] > 0.999) return bg;
      node = node.parentElement;
    }
    return parse(getComputedStyle(document.body).backgroundColor) || [255,255,255,1];
  };
  // 只检查真正承载文字的节点，避免把纯装饰元素算进来。
  for (const el of document.querySelectorAll('*')) {
    const text = Array.from(el.childNodes)
      .filter(n => n.nodeType === 3)
      .map(n => n.textContent.trim())
      .join('');
    if (!text) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    if (parseFloat(cs.opacity) < 0.5) continue;
    const fg = parse(cs.color);
    if (!fg) continue;
    const bg = opaqueBg(el);
    // 半透明前景色与背景合成
    const a = fg[3];
    const solid = [fg[0]*a + bg[0]*(1-a), fg[1]*a + bg[1]*(1-a), fg[2]*a + bg[2]*(1-a)];
    const size = parseFloat(cs.fontSize);
    const weight = parseInt(cs.fontWeight) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    out.push({
      text: text.slice(0, 18),
      fg: solid.map(Math.round),
      bg: bg.slice(0,3).map(Math.round),
      size, weight, large,
      cls: el.className && typeof el.className === 'string' ? el.className : ''
    });
  }
  return out;
}
"""


def shoot():
    shots: dict[tuple[str, str], pathlib.Path] = {}
    findings = []
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        page = browser.new_page(
            viewport={"width": LOGICAL_WIDTH, "height": 900},
            device_scale_factor=2,
        )
        for variant in variants:
            for mode in modes:
                target = out_dir / f"{variant}-{mode}.html"
                page.goto(target.as_uri())
                page.wait_for_timeout(250)
                out = out_dir / f"{variant}-{mode}.png"
                page.screenshot(
                    path=str(out),
                    clip={"x": 0, "y": 0, "width": LOGICAL_WIDTH, "height": SHOT_HEIGHT},
                )
                shots[(variant, mode)] = out

                for item in page.evaluate(CHECK_JS):
                    if item["text"].startswith("方向") or "·" in item["text"][:1]:
                        pass
                    ratio = contrast(item["fg"], item["bg"])
                    need = 3.0 if item["large"] else 4.5
                    if ratio < need:
                        findings.append(
                            {
                                "variant": variant,
                                "mode": mode,
                                "text": item["text"],
                                "ratio": round(ratio, 2),
                                "need": need,
                                "size": item["size"],
                                "fg": item["fg"],
                                "bg": item["bg"],
                            }
                        )
                print(f"  OK {variant}/{mode}")
        browser.close()

    (out_dir / "contrast.json").write_text(
        json.dumps(findings, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return shots, findings


def compose(shots):
    pad, gap = 26, 22
    images = {k: Image.open(v).convert("RGB") for k, v in shots.items()}
    col_w = max(i.width for i in images.values())
    row_h = max(i.height for i in images.values())
    width = pad * 2 + col_w * len(variants) + gap * (len(variants) - 1)
    height = pad * 2 + row_h * len(modes) + gap * (len(modes) - 1)
    sheet = Image.new("RGB", (width, height), "#dcdce2")
    for r, mode in enumerate(modes):
        for c, variant in enumerate(variants):
            sheet.paste(
                images[(variant, mode)],
                (pad + c * (col_w + gap), pad + r * (row_h + gap)),
            )
    out = out_dir / "tsinghua-compare.png"
    sheet.save(out, optimize=True)
    print(f"  OK 对比图 -> {out.relative_to(repo_root)}  {sheet.width}x{sheet.height}")


if __name__ == "__main__":
    if not all((out_dir / f"{v}-{m}.html").exists() for v in variants for m in modes):
        print("  先运行 node scripts/ui-tsinghua.mjs", file=sys.stderr)
        raise SystemExit(1)
    shots, findings = shoot()
    compose(shots)
    print()

    # 分类统计。**不按项数判断成败** —— 因为 iOS 系统色本身就不满足 WCAG AA
    # （secondaryLabel 的 alpha 0.60 实算只有 3.44:1），把这些算成「失败」
    # 只会激励为了过检查而扭曲设计。所以按「哪一类文字」归类，由人判断。
    def bucket(item):
        t, size = item["text"], item["size"]
        # 语义色（绿/橙）是刻意的标记色，不是正文
        if item["fg"][1] > 140 and item["fg"][0] < 120:
            return "语义色标记（苹果自己也不达 AA，刻意保留）"
        if t in ("寻物", "招领", "寻找中", "待认领"):
            return "语义色标记（苹果自己也不达 AA，刻意保留）"
        if size >= 15:
            return "正文级（必须修）"
        return "小字标签/次要文字"

    groups: dict[str, list] = {}
    for f in findings:
        groups.setdefault(bucket(f), []).append(f)

    print(f"  对比度检查：{len(findings)} 项低于 WCAG AA（按类分）\n")
    for name, items in sorted(groups.items(), key=lambda kv: -len(kv[1])):
        print(f"  【{name}】{len(items)} 项")
        seen = set()
        for it in items:
            key = it["text"][:10]
            if key in seen:
                continue
            seen.add(key)
            print(
                f"      「{it['text']}」{it['ratio']}:1  "
                f"{it['size']}px  {it['variant']}/{it['mode']}"
            )
            if len(seen) >= 6:
                rest = len({i['text'][:10] for i in items}) - len(seen)
                if rest > 0:
                    print(f"      …另有 {rest} 种")
                break
        print()
    (out_dir / "contrast.json").write_text(
        json.dumps(findings, ensure_ascii=False, indent=2), encoding="utf-8"
    )
