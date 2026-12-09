"""截图 frontend-qa/mockup/*.html，拼成一张四联对比图。

## 为什么先量高度再裁切

四个页面的内容长度差很多（发布页最长、我的页最短）。如果统一按一个固定高度
裁，短的那几页会拖一大片白底，长的那页又会把底部导航切掉 —— 而「底部导航有
没有被内容压住」正是要看的重点之一。所以先用 JS 量出真实内容高度，
再按各自的高度裁切，最后按最高的一页对齐铺开。

## 为什么不用 full_page

`app-tabbar` 是 `position: fixed`。Chromium 在 `full_page` 截图时会把
fixed 元素重定位到整页底部，于是底部导航会跑到一个真机上不可能出现的位置。
固定视口 + 按内容高度裁切才是真机的样子。
"""

from __future__ import annotations

import pathlib

from PIL import Image
from playwright.sync_api import sync_playwright

repo_root = pathlib.Path(__file__).resolve().parent.parent
out_dir = repo_root / "frontend-qa" / "mockup"

# iPhone 类机型的逻辑尺寸。宽度必须是 375：WXSS 的 rpx→px 是按
# 「750rpx = 375px」换算的，宽度一变所有间距都会失真。
LOGICAL_WIDTH = 375
# 视口高度取得**比内容矮**是故意的：`.page-wrap` 有 `min-height: 100vh`，
# 视口一高，body 的 scrollHeight 就被撑到视口高度，量出来的永远是 1200、
# 看不到内容的真实长度。取 640 之后 body 高度就只由内容决定。
VIEWPORT_HEIGHT = 640
SCALE = 2
MAX_SHOT_HEIGHT = 2600

PAGES = [
    ("01-home", "首页 · 检索"),
    ("02-publish", "发布"),
    ("03-nfc", "NFC"),
    ("04-me", "我的"),
]


def shoot() -> dict[str, pathlib.Path]:
    shots: dict[str, pathlib.Path] = {}
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        page = browser.new_page(
            viewport={"width": LOGICAL_WIDTH, "height": VIEWPORT_HEIGHT},
            device_scale_factor=SCALE,
        )
        for name, _title in PAGES:
            target = out_dir / f"{name}.html"
            page.goto(target.as_uri())
            page.wait_for_timeout(300)
            # 量真实内容高度。**排除固定的底部导航**：它 position: fixed，
            # 量进来只会得到「视口高度」这个与内容无关的数字。
            # 负 margin（白卡压紫色头部）不影响这里：量的是子元素的
            # 底边绝对位置，负 margin 只会让底边更靠上。
            height = page.evaluate(
                """() => {
                    const kids = Array.from(document.body.children)
                        .filter((el) => getComputedStyle(el).position !== 'fixed');
                    const bottom = kids.reduce((max, el) => {
                        const r = el.getBoundingClientRect();
                        return Math.max(max, r.bottom + window.scrollY);
                    }, 0);
                    return Math.ceil(bottom);
                }"""
            )
            height = min(max(height, 640), MAX_SHOT_HEIGHT)
            out = out_dir / f"{name}.png"
            page.screenshot(
                path=str(out),
                clip={"x": 0, "y": 0, "width": LOGICAL_WIDTH, "height": height},
            )
            shots[name] = out
            print(f"  OK {name} -> {out.relative_to(repo_root)}  ({LOGICAL_WIDTH}x{height})")
        browser.close()
    return shots


def compose(shots: dict[str, pathlib.Path]) -> None:
    pad, gap, label_h = 26, 22, 0
    images = [Image.open(shots[name]).convert("RGB") for name, _ in PAGES]
    col_w = max(im.width for im in images)
    row_h = max(im.height for im in images)

    width = pad * 2 + col_w * len(images) + gap * (len(images) - 1)
    height = pad * 2 + row_h + label_h
    sheet = Image.new("RGB", (width, height), "#dcdce2")

    for index, im in enumerate(images):
        x = pad + index * (col_w + gap)
        # 顶部对齐：底部导航的位置差异一眼能看出来，不该被居中掩盖。
        sheet.paste(im, (x, pad))

    out = out_dir / "mockup-compare.png"
    sheet.save(out, optimize=True)
    print(f"  OK 对比图 -> {out.relative_to(repo_root)}  {sheet.width}x{sheet.height}")


if __name__ == "__main__":
    missing = [n for n, _ in PAGES if not (out_dir / f"{n}.html").exists()]
    if missing:
        raise SystemExit(f"  先运行 node scripts/ui-mockup.mjs 生成 HTML（缺 {missing}）")
    compose(shoot())
