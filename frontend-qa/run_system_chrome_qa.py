#!/usr/bin/env python3
"""Run the frontend-design browser QA against an installed system Chrome.

This adapter keeps the skill's checks and report schema intact while avoiding a
second browser download when Playwright's bundled Chromium is unavailable.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import sys
from typing import Any

from playwright.sync_api import sync_playwright  # noqa: F401
from playwright.sync_api._generated import BrowserType


SKILL_SCRIPTS = pathlib.Path(
    r"C:\Users\WangZQ\.codex\skills\light-frontend-design\scripts"
)
DEFAULT_CHROME = pathlib.Path(
    r"C:\Program Files\Google\Chrome\Application\chrome.exe"
)


def audit_with_system_chrome(
    url: str,
    out_dir: pathlib.Path,
    chrome_path: pathlib.Path,
    timeout_ms: int,
) -> dict:
    sys.path.insert(0, str(SKILL_SCRIPTS))
    import browser_qa

    original_launch = BrowserType.launch
    original_focus_probe = browser_qa._focus_probe

    def launch_system_chrome(self, *args, **kwargs):
        kwargs.setdefault("executable_path", str(chrome_path))
        return original_launch(self, *args, **kwargs)

    def focus_probe(page: Any, count: int) -> dict[str, Any]:
        """Keep the skill probe but use unique DOM paths as locators."""
        reached: list[str] = []
        no_indicator: list[str] = []
        for _ in range(min(count + 2, 80)):
            page.keyboard.press("Tab")
            data = page.evaluate(
                """() => {
                  const el = document.activeElement;
                  if (!el || el === document.body) return null;
                  const path = [];
                  let cursor = el;
                  while (cursor && cursor !== document.body) {
                    const parent = cursor.parentElement;
                    if (!parent) break;
                    const index = [...parent.children].indexOf(cursor) + 1;
                    path.unshift(`${cursor.tagName.toLowerCase()}:nth-child(${index})`);
                    cursor = parent;
                  }
                  const s = getComputedStyle(el);
                  return {
                    loc: path.join(" > "),
                    indicator:
                      (s.outlineStyle !== "none" && parseFloat(s.outlineWidth || "0") > 0) ||
                      (s.boxShadow && s.boxShadow !== "none"),
                  };
                }"""
            )
            if data and data["loc"] not in reached:
                reached.append(data["loc"])
                if not data["indicator"]:
                    no_indicator.append(data["loc"])
        page.evaluate("() => document.activeElement?.blur()")
        return {
            "reached_unique": reached,
            "reached_count": len(reached),
            "focus_indicator_heuristic_missing": no_indicator,
        }

    BrowserType.launch = launch_system_chrome
    browser_qa._focus_probe = focus_probe
    try:
        return browser_qa.audit_target(
            target=url,
            out_dir=out_dir,
            timeout_ms=timeout_ms,
        )
    finally:
        BrowserType.launch = original_launch
        browser_qa._focus_probe = original_focus_probe


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://127.0.0.1:5173")
    parser.add_argument(
        "--chrome",
        type=pathlib.Path,
        default=DEFAULT_CHROME,
    )
    parser.add_argument(
        "--out",
        type=pathlib.Path,
        default=pathlib.Path("frontend-qa/browser"),
    )
    parser.add_argument(
        "--report",
        type=pathlib.Path,
        default=pathlib.Path("frontend-qa/reports/browser.json"),
    )
    parser.add_argument("--timeout-ms", type=int, default=30000)
    args = parser.parse_args()

    if not args.chrome.exists():
        print(f"Chrome executable not found: {args.chrome}", file=sys.stderr)
        return 2

    report = audit_with_system_chrome(
        args.url,
        args.out,
        args.chrome,
        args.timeout_ms,
    )
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(
        json.dumps(report, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["status"] in {"PASS", "WARN"} else 1


if __name__ == "__main__":
    raise SystemExit(main())
