"""把 frontend-qa/location/*.html 截成 PNG。

用 Python 而不是 Node：Playwright 在本机是 Python 包，Node 侧没有安装。
`channel="chrome"` 走系统已装的 Chrome，不依赖 Playwright 自带浏览器。

## 为什么固定 clip 而不是 full_page

`full_page=True` 会把 `position: fixed` 的元素按文档总高度重新定位，
于是底栏会跑到页面中间、看起来像「底栏压住了卡片」。
那是截图机制的产物，不是设计问题 —— 上一次就被它误导过。
这里固定截 375 宽、按内容高度截取，保证看到的是真实首屏。

## 为什么同时导出可测量的事实

截图能看出「不好看」，但看不出「为什么」。所以这里顺带把关键元素的实际
计算样式打出来（字号、颜色、间距、是否溢出），把主观印象落到可核对的数字上。
"""

from __future__ import annotations

import json
import pathlib

from playwright.sync_api import sync_playwright

repo_root = pathlib.Path(__file__).resolve().parent.parent
out_dir = repo_root / "frontend-qa" / "location"
LOGICAL_WIDTH = 375

PAGES = {
    "home-nearby": 1180,
    "publish-map-pick": 900,
    "detail-map": 1180,
    # 地图页独立成页，高度与 ui-map.mjs 里固定的一致。
    "map-page": 812,
    "map-page-sheet": 812,
    "map-page-empty": 812,
    # 两张卡片（默认态 + 按下态）加外边距的总高度。
    "home-map-entry": 200,
    # 聚合列表：卡片比单条详情高，同样按整屏截。
    "map-page-group": 812,
}

# 只测量本次新增/改动的元素，避免噪声。
MEASURE_SELECTORS = [
    ".near-toggle",
    ".near-toggle__dot",
    ".landmark-chip.is-active",
    ".landmark-chips--near .landmark-chip",
    ".near-hint",
    ".near-hint__toggle",
    ".map-panel",
    ".map-panel__scope",
    ".map-panel__count",
    ".home-map",
    ".map-panel__hint",
    ".map-pick",
    ".map-pick--on",
    ".map-pick__title",
    ".map-pick__hint",
    ".map-pick__btn",
    ".map-pick__btn--ghost",
    ".map-pick__btn--busy",
    ".item-card__place",
    ".item-card__pin",
    ".item-card__distance",
    ".detail-map__canvas",
    ".detail-map__hint",
    # 地图页
    ".map-page",
    ".map-page__canvas",
    ".map-hud",
    ".map-tab.is-active",
    ".map-legend__item",
    ".map-note",
    ".map-sheet",
    ".map-sheet__title",
    ".map-sheet__source--user",
    ".map-sheet__source--estimate",
    ".map-state__card",
    # 聚合相关
    ".map-legend__note",
    ".map-legend__cluster",
    ".map-row",
    ".map-row__title",
    ".map-row__meta",
    ".map-sheet__list",
    ".map-sheet__subtitle",
    ".app-tabbar__inner",
    ".app-tabbar__item",
    ".app-tabbar__item.is-active",
    # 首页地图入口
    ".map-entry",
    ".map-entry.is-pressed",
    ".map-entry__title",
]

MEASURE_JS = """
(selectors) => {
  const out = [];
  for (const sel of selectors) {
    const nodes = Array.from(document.querySelectorAll(sel));
    if (nodes.length === 0) {
      out.push({ selector: sel, found: 0 });
      continue;
    }
    // 同一选择器可能命中多个（例如两个状态各一个），全部记录。
    nodes.forEach((el, index) => {
      const cs = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      // 多行截断的元素「溢出」是**设计如此**：文字本来就比盒子长。
      // 不区分这一点会把有意截断误报成布局缺陷，淹掉真正的问题。
      const clamped = cs.webkitLineClamp && cs.webkitLineClamp !== "none";

      /*
       * 溢出只在「内容真的漏出去了」时才算问题。
       *
       * 只看 `scrollHeight - clientHeight` 会把两类**故意的**容器误报：
       *   - 自己声明了 `overflow: hidden` —— 地图页就是：内容是 100vh 高，
       *     页面只占 `100vh - 116rpx`，差额正好是 tabbar 的位置；
       *   - 自己就是滚动容器 —— 聚合列表的 `scroll-view`，内容超过
       *     max-height 时本来就该滚。
       *
       * 只保留 `overflow: visible`：内容漏出盒子又没被裁掉，
       * 那才会真的压到别的东西上。
       */
      const clipsY =
        cs.overflowY === "hidden" ||
        cs.overflowY === "auto" ||
        cs.overflowY === "scroll";
      const clipsX =
        cs.overflowX === "hidden" ||
        cs.overflowX === "auto" ||
        cs.overflowX === "scroll";

      out.push({
        selector: sel,
        index,
        found: nodes.length,
        fontSize: cs.fontSize,
        color: cs.color,
        background: cs.backgroundColor,
        fontWeight: cs.fontWeight,
        clamped: Boolean(clamped),
        // 溢出检测：内容比容器宽/高、且没被裁掉，才说明布局有问题。
        overflowX: clipsX ? 0 : el.scrollWidth - el.clientWidth,
        overflowY: clipsY ? 0 : el.scrollHeight - el.clientHeight,
        // 原始差额仍然记下来：排查时能看出「这里有多少内容被裁掉了」。
        clippedY: el.scrollHeight - el.clientHeight,
        // <map> 的高度塌成 0 是最典型的失败，所以显式记录尺寸。
        width: Math.round(rect.width * 100) / 100,
        height: Math.round(rect.height * 100) / 100,
        // 文本内容用于核对是否真的渲染出内容（空元素高度也会是 0）。
        text: (el.textContent || "").trim().slice(0, 40),
      });
    });
  }
  return out;
}
"""


def shoot() -> None:
    findings: dict[str, list[dict]] = {}

    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        page = browser.new_page(
            viewport={"width": LOGICAL_WIDTH, "height": 812},
            device_scale_factor=2,
        )
        for name, height in PAGES.items():
            target = out_dir / f"{name}.html"
            if not target.exists():
                print(f"  跳过（缺 HTML）：{name}")
                continue
            page.goto(target.as_uri())
            page.wait_for_timeout(250)
            out = out_dir / f"{name}.png"
            # 视口高度必须是 812 而不是随便给一个值。
            #
            # 地图页的高度写的是 `calc(100vh - 116rpx)`，`position: fixed` 的
            # tabbar 也是按视口算的。视口给了 900、裁剪给 812 的时候，
            # fixed 的 tabbar 落在 841~900（页面之外），截图里**整条都不见了** ——
            # 于是「卡片有没有被 tabbar 盖住」这个问题就被截图掩盖掉了，
            # 看起来完全正常。设成 812 之后 tabbar 刚好落在 753~812。
            page.screenshot(
                path=str(out),
                clip={"x": 0, "y": 0, "width": LOGICAL_WIDTH, "height": height},
            )
            findings[name] = page.evaluate(MEASURE_JS, MEASURE_SELECTORS)
            print(f"  OK {name} -> {out.relative_to(repo_root)}")

        browser.close()

    report = out_dir / "measurements.json"
    report.write_text(
        json.dumps(findings, ensure_ascii=False, indent=2), encoding="utf8"
    )

    # 直接把值得注意的地方打到终端，省得再翻 JSON。
    print("\n  ── 逐项核对 ──")
    for name, rows in findings.items():
        print(f"\n  [{name}]")
        for row in rows:
            if row.get("found", 0) == 0:
                # 「未找到」在当前页面是正常的：一个页面不会用到全部选择器。
                # 因此不计入问题，只是跳过。
                continue
            flags = []
            if row["height"] == 0:
                flags.append("高度为 0！")
            if row["overflowX"] > 0:
                flags.append(f"横向溢出 {row['overflowX']}px")
            # 多行截断的纵向「溢出」是设计如此，不报。
            if row["overflowY"] > 0 and not row.get("clamped"):
                flags.append(f"纵向溢出 {row['overflowY']}px")
            mark = "✗" if flags else "·"
            note = f"  {' '.join(flags)}" if flags else ""
            clamp = " [截断]" if row.get("clamped") else ""
            print(
                f"    {mark} {row['selector']:<28} "
                f"{row['fontSize']:>7} {row['width']:>6.1f}x{row['height']:<6.1f}"
                f"{clamp} {row['text'][:22]}{note}"
            )

    print(f"\n  测量明细 -> {report.relative_to(repo_root)}")


if __name__ == "__main__":
    shoot()

