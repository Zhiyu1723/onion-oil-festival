"""截图 frontend-qa/apple/*.html，并拼成对比图。

排版：3 列（三个变体）× 2 行（浅色 / 深色）。
不是 6 列一排 —— 那样每张只有 250px 宽，字号层级就看不清了，
而字阶正是这一版要展示的核心。
"""

from __future__ import annotations

import pathlib
import sys

from PIL import Image
from playwright.sync_api import sync_playwright

repo_root = pathlib.Path(__file__).resolve().parent.parent
out_dir = repo_root / "frontend-qa" / "apple"
variants = ["grouped", "inset", "plain"]
modes = ["light", "dark"]
LOGICAL_WIDTH = 375
SHOT_HEIGHT = 720


def shoot() -> dict[tuple[str, str], pathlib.Path]:
    shots: dict[tuple[str, str], pathlib.Path] = {}
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        page = browser.new_page(
            viewport={"width": LOGICAL_WIDTH, "height": 900},
            device_scale_factor=2,
        )
        for variant in variants:
            for mode in modes:
                target = out_dir / f"ai-{variant}-{mode}.html"
                page.goto(target.as_uri())
                page.wait_for_timeout(250)
                out = out_dir / f"ai-{variant}-{mode}.png"
                # 固定裁切，保证所有稿子同高、可直接并排。
                # 不用 full_page：fixed 底部栏会被重定位到页面中间。
                page.screenshot(
                    path=str(out),
                    clip={"x": 0, "y": 0, "width": LOGICAL_WIDTH, "height": SHOT_HEIGHT},
                )
                shots[(variant, mode)] = out
                print(f"  OK {variant}/{mode} -> {out.relative_to(repo_root)}")
        browser.close()
    return shots


def compose(shots: dict[tuple[str, str], pathlib.Path]) -> None:
    pad, gap = 26, 22
    images = {k: Image.open(v).convert("RGB") for k, v in shots.items()}
    col_w = max(im.width for im in images.values())
    row_h = max(im.height for im in images.values())

    width = pad * 2 + col_w * len(variants) + gap * (len(variants) - 1)
    height = pad * 2 + row_h * len(modes) + gap * (len(modes) - 1)
    sheet = Image.new("RGB", (width, height), "#dcdce2")

    for r, mode in enumerate(modes):
        for c, variant in enumerate(variants):
            im = images[(variant, mode)]
            x = pad + c * (col_w + gap)
            y = pad + r * (row_h + gap)
            sheet.paste(im, (x, y))

    out = out_dir / "apple-compare.png"
    sheet.save(out, optimize=True)
    print(f"  OK 对比图 -> {out.relative_to(repo_root)}  {sheet.width}x{sheet.height}")


if __name__ == "__main__":
    if not all((out_dir / f"ai-{v}-{m}.html").exists() for v in variants for m in modes):
        print("  先运行 node scripts/ui-apple.mjs 生成 HTML", file=sys.stderr)
        raise SystemExit(1)
    compose(shoot())
