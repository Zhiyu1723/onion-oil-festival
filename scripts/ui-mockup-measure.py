"""量一下 frontend-qa/mockup/*.html 的关键几何，用来核验版式。

## 为什么要单独量而不是只看截图

「白卡压紫色头部」这个版式靠负 margin 实现，**压过头就会盖住头部文案**。
这种事在截图上是「文字忽然断了」，很容易被当成字体或换行问题，
而真正的原因是一个像素级的负 margin。所以这里把「文案底边」与
「白卡顶边」直接相减，得到一个可以判断的数字：负数就是被盖住了。

## 用 py 启动器

这台机器 PATH 上的 `python.exe` 是 Microsoft Store 的占位符（一跑就提示
去商店安装），真实解释器在 `%LOCALAPPDATA%\\Python\\pythoncore-*` 下面。
脚本本身不关心用哪个解释器，命令行上用 `py` 启动器即可。
"""

from __future__ import annotations

import pathlib

from playwright.sync_api import sync_playwright

repo_root = pathlib.Path(__file__).resolve().parent.parent
out_dir = repo_root / "frontend-qa" / "mockup"

# (页面, 选择器, 说明)
TARGETS = [
    ("02-publish", ".publish-hero", "发布页紫色头部"),
    ("02-publish", ".publish-content", "发布页白卡容器"),
    ("02-publish", ".publish-hero__copy", "发布页头部说明文字"),
    ("03-nfc", ".nfc-hero", "NFC 页紫色头部"),
    ("03-nfc", ".nfc-content", "NFC 页白卡容器"),
    ("03-nfc", ".nfc-hero__copy", "NFC 页头部说明文字"),
    ("04-me", ".me-header", "我的页紫色头部"),
    ("04-me", ".identity-card", "我的页身份卡"),
    ("01-home", ".hero", "首页紫色头部"),
    ("01-home", ".home-content", "首页内容容器"),
    ("01-home", ".search-card", "首页检索卡"),
]

# (页面, 上方元素, 下方元素) —— 检查下方元素有没有盖住上方元素
OVERLAPS = [
    ("02-publish", ".publish-hero__copy", ".publish-content"),
    ("03-nfc", ".nfc-hero__copy", ".nfc-content"),
    ("04-me", ".me-header__copy", ".identity-card"),
    ("01-home", ".hero__cta", ".home-content"),
]

# 底部导航是 `position: fixed`，会盖住它下面的内容。这里检查每页
# **最后一个可操作元素**是否落在导航栏后面 —— 盖住了就是「按钮点不到」，
# 截图里往往看不出来（字被半透明条压住，容易以为只是位置靠下）。
TABBAR_CHECKS = [
    ("02-publish", ".submit-button", "发布页提交按钮"),
    ("03-nfc", ".asset-card", "NFC 页最后一张卡片"),
    ("04-me", ".record-tabs", "我的页分段控件"),
    ("01-home", ".search-card", "首页检索卡"),
]


def main() -> None:
    missing = [n for n, _, _ in TARGETS if not (out_dir / f"{n}.html").exists()]
    if missing:
        raise SystemExit(f"  先运行 node scripts/ui-mockup.mjs 生成 HTML（缺 {missing}）")

    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        page = browser.new_page(viewport={"width": 375, "height": 640})

        current = None
        for name, selector, label in TARGETS:
            if name != current:
                page.goto((out_dir / f"{name}.html").as_uri())
                page.wait_for_timeout(150)
                current = name
                print(f"\n  ── {name} ──")
            info = page.evaluate(
                """(s) => {
                    const el = document.querySelector(s);
                    if (!el) return null;
                    const r = el.getBoundingClientRect();
                    const cs = getComputedStyle(el);
                    return {
                        top: Math.round(r.top), bottom: Math.round(r.bottom),
                        h: Math.round(r.height),
                        padTop: cs.paddingTop, padBottom: cs.paddingBottom,
                        mt: cs.marginTop
                    };
                }""",
                selector,
            )
            if info is None:
                print(f"    !! 找不到 {selector}（{label}）")
                continue
            print(
                f"    {label:<16} top={info['top']:>4} bottom={info['bottom']:>4} "
                f"h={info['h']:>4} padTop={info['padTop']} padBottom={info['padBottom']} "
                f"mt={info['mt']}"
            )

        print("\n  ── 重叠检查（负数 = 下方元素盖住了上方元素）──")
        current = None
        for name, upper, lower in OVERLAPS:
            if name != current:
                page.goto((out_dir / f"{name}.html").as_uri())
                page.wait_for_timeout(150)
                current = name
            gap = page.evaluate(
                """([u, l]) => {
                    const a = document.querySelector(u);
                    const b = document.querySelector(l);
                    if (!a || !b) return null;
                    return Math.round(a.getBoundingClientRect().bottom - b.getBoundingClientRect().top);
                }""",
                [upper, lower],
            )
            if gap is None:
                print(f"    !! {name}: 找不到 {upper} 或 {lower}")
                continue
            verdict = "被盖住" if gap > 0 else "OK"
            print(f"    {name:<12} {upper} 底边 - {lower} 顶边 = {gap:>4}px  [{verdict}]")

        print("\n  ── 底部导航遮挡检查 ──")
        print("    （导航栏是 position: fixed，所以判定的是「页面滚到底时」还盖不盖住）")
        current = None
        for name, selector, label in TABBAR_CHECKS:
            if name != current:
                page.goto((out_dir / f"{name}.html").as_uri())
                page.wait_for_timeout(150)
                current = name
            result = page.evaluate(
                """([s]) => {
                    const el = document.querySelector(s);
                    const bar = document.querySelector('.app-tabbar');
                    if (!el || !bar) return null;
                    const cs = getComputedStyle(document.body);
                    // 文档总高（含 .page-wrap 的 padding-bottom，那正是给导航栏留的位）
                    const docHeight = Math.max(
                        document.body.scrollHeight, document.documentElement.scrollHeight
                    );
                    const viewport = window.innerHeight;
                    const maxScroll = Math.max(0, docHeight - viewport);
                    const elBottomDoc = el.getBoundingClientRect().bottom + window.scrollY;
                    const barHeight = bar.getBoundingClientRect().height;
                    /*
                     * 滚到底时，页面底部与视口底部对齐；导航栏贴在视口底部，
                     * 所以它在文档坐标里的顶边就是「文档总高 − 导航栏高」。
                     */
                    return {
                        elBottom: Math.round(elBottomDoc),
                        barHeight: Math.round(barHeight),
                        barTopAtBottom: Math.round(docHeight - barHeight),
                        docHeight: Math.round(docHeight)
                    };
                }""",
                [selector],
            )
            if result is None:
                print(f"    !! {name}: 找不到 {selector}")
                continue
            clearance = result["barTopAtBottom"] - result["elBottom"]
            verdict = "被盖住" if clearance < 0 else "OK"
            print(
                f"    {name:<12} {label:<14} 元素底={result['elBottom']:>5} "
                f"滚到底时导航栏顶={result['barTopAtBottom']:>5} 余量={clearance:>5}px  [{verdict}]"
            )

        browser.close()


if __name__ == "__main__":
    main()
