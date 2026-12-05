"""把 frontend-qa/directions/*.html 截成 PNG，并拼成一张对比图。

用 Python 而不是 Node：Playwright 在本机是 Python 包
（`C:\\Users\\...\\Python\\pythoncore-3.14-64\\Lib\\site-packages\\playwright`），
Node 侧没有安装。用 `channel="chrome"` 走系统已装的 Chrome，
不依赖 Playwright 自带浏览器（本机 ms-playwright 目录里没有下载过）。

对比图用 PIL 拼，而不是在浏览器里排三列：三张稿子各自是独立文档，
在浏览器里并排需要额外包一层 iframe 缩放，反而看不清真实字号。
"""

from __future__ import annotations

import pathlib
import sys

from PIL import Image
from playwright.sync_api import sync_playwright

repo_root = pathlib.Path(__file__).resolve().parent.parent
out_dir = repo_root / "frontend-qa" / "directions"
keys = ["A", "B", "C"]
LOGICAL_WIDTH = 375


def shoot() -> list[pathlib.Path]:
    shots: list[pathlib.Path] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        page = browser.new_page(
            viewport={"width": LOGICAL_WIDTH, "height": 900},
            device_scale_factor=2,
        )
        for key in keys:
            target = out_dir / f"direction-{key}.html"
            page.goto(target.as_uri())
            page.wait_for_timeout(300)
            out = out_dir / f"direction-{key}.png"
            # 截取首屏可视区域（约一屏半），而不是 full_page。
            # full_page 会把 position:fixed 的底部栏按文档高度重定位到页面中间，
            # 看起来像「底栏压住了卡片」——那是截图机制的产物，不是设计问题。
            # 固定截 375x760 能保证三张稿子高度一致，便于并排比较。
            page.screenshot(
                path=str(out),
                clip={"x": 0, "y": 0, "width": LOGICAL_WIDTH, "height": 760},
            )
            shots.append(out)
            print(f"  OK 方向 {key} -> {out.relative_to(repo_root)}")
        browser.close()
    return shots


def compose(shots: list[pathlib.Path]) -> None:
    """三张并排 + 留白，顶部标方向名。"""
    images = [Image.open(s).convert("RGB") for s in shots]
    gap = 28
    pad = 28
    label_h = 56

    height = max(im.height for im in images)
    width = pad * 2 + sum(im.width for im in images) + gap * (len(images) - 1)
    sheet = Image.new("RGB", (width, height + label_h + pad), "#e8e8ee")

    x = pad
    for key, im in zip(keys, images):
        sheet.paste(im, (x, label_h))
        x += im.width + gap

    out = out_dir / "directions-compare.png"
    sheet.save(out, optimize=True)
    print(f"  OK 对比图 -> {out.relative_to(repo_root)}  {sheet.width}x{sheet.height}")


if __name__ == "__main__":
    if not all((out_dir / f"direction-{k}.html").exists() for k in keys):
        print("  先运行 node scripts/ui-directions.mjs 生成 HTML", file=sys.stderr)
        raise SystemExit(1)
    compose(shoot())
