#!/usr/bin/env python3
"""Browser-level smoke test for the complete lost-and-found workflow."""

from __future__ import annotations

import base64
import json
import pathlib
import re
import time
from datetime import datetime

from playwright.sync_api import Page, expect, sync_playwright


BASE_URL = "http://127.0.0.1:5173"
CHROME_PATH = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
OUT_DIR = pathlib.Path("frontend-qa/e2e")
REPORT_PATH = pathlib.Path("frontend-qa/reports/e2e.json")


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def watch_errors(label: str, page: Page, errors: list[dict[str, str]]) -> None:
    page.on(
        "console",
        lambda message: errors.append(
            {"page": label, "type": "console", "message": message.text}
        )
        if message.type == "error"
        else None,
    )
    page.on(
        "pageerror",
        lambda error: errors.append(
            {"page": label, "type": "page", "message": str(error)}
        ),
    )


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    run_id = f"{int(time.time())}"
    title = f"端到端测试蓝色票夹-{run_id}"
    owner_contact = f"owner-e2e-{run_id}@example.test"
    applicant_contact = f"applicant-e2e-{run_id}@example.test"
    match_contact = f"match-e2e-{run_id}@example.test"
    owner_id = f"e2e-owner-{run_id}"
    applicant_id = f"e2e-applicant-{run_id}"
    match_id = f"e2e-match-{run_id}"
    errors: list[dict[str, str]] = []
    steps: list[dict[str, str]] = []
    result: dict = {
        "schema": "guixun.browser_e2e.v1",
        "status": "FAIL",
        "startedAt": now_iso(),
        "runId": run_id,
        "errors": errors,
        "steps": steps,
    }

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            headless=True,
            executable_path=CHROME_PATH,
        )
        owner_context = browser.new_context(
            viewport={"width": 1440, "height": 900}
        )
        owner_context.add_init_script(
            "localStorage.setItem('guixun-anonymous-user-id', "
            f"'{owner_id}')"
        )
        owner_page = owner_context.new_page()
        watch_errors("owner", owner_page, errors)

        owner_page.goto(BASE_URL, wait_until="networkidle")
        search = owner_page.get_by_placeholder("搜索物品名称、描述或地点")
        search.fill("雨伞")
        expect(owner_page.get_by_text("找到 1 条")).to_be_visible()
        expect(
            owner_page.get_by_role("heading", name="拾到一把黑色长柄雨伞")
        ).to_be_visible()
        steps.append({"step": "首页关键词检索", "status": "PASS"})

        search.fill("绿卡包")
        expect(
            owner_page.get_by_role(
                "heading", name="深绿色卡包，内有校园卡"
            )
        ).to_be_visible()
        expect(
            owner_page.get_by_text("本地模糊匹配", exact=True)
        ).to_be_visible()
        steps.append({"step": "近似词模糊召回", "status": "PASS"})

        search.fill("黑伞红绳")
        expect(
            owner_page.get_by_role("heading", name="拾到一把黑色长柄雨伞")
        ).to_be_visible()
        expect(owner_page.get_by_text("描述线索相似")).to_be_visible()
        steps.append({"step": "非连续线索模糊召回", "status": "PASS"})

        ai_status = owner_page.request.get(f"{BASE_URL}/api/ai/status").json()
        ai_button = owner_page.get_by_role("button", name="AI 语义搜索")
        expect(ai_button).to_be_enabled()
        if not ai_status["configured"]:
            ai_button.click()
            expect(
                owner_page.get_by_text(
                    "AI 尚未在服务端配置，已使用本地模糊匹配"
                )
            ).to_be_visible()
            steps.append({"step": "未配置 AI 时自动降级", "status": "PASS"})

        search.fill("")
        owner_page.get_by_role("button", name="招领", exact=True).click()
        expect(owner_page.get_by_text("等待认领", exact=False).first).to_be_visible()
        steps.append({"step": "招领类型筛选", "status": "PASS"})

        owner_page.goto(f"{BASE_URL}/publish", wait_until="networkidle")
        png_bytes = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        )
        owner_page.locator("#item-image").set_input_files(
            {
                "name": "end-to-end-test.png",
                "mimeType": "image/png",
                "buffer": png_bytes,
            }
        )
        preview = owner_page.get_by_alt_text("待上传图片预览")
        expect(preview).to_be_visible()
        assert preview.get_attribute("src").startswith("data:image/jpeg;base64,")
        owner_page.get_by_role("button", name="移除图片").click()
        expect(preview).to_have_count(0)
        steps.append({"step": "图片压缩与预览", "status": "PASS"})

        owner_page.get_by_label("物品名称").fill(title)
        owner_page.get_by_label("物品类别").select_option("证件卡包")
        owner_page.get_by_label("遗失地点").fill("端到端测试楼 3 层")
        owner_page.get_by_label("详细描述").fill(
            "蓝色布面票夹，角落有一枚白色月亮刺绣，内有一张空白便签。"
        )
        owner_page.get_by_label("接收申请的联系方式").fill(owner_contact)
        owner_page.get_by_role("button", name="发布到信息板").click()
        owner_page.wait_for_url(re.compile(r"/items/[^/]+$"))
        item_url = owner_page.url
        item_id = item_url.rstrip("/").rsplit("/", 1)[-1]
        expect(owner_page.get_by_role("heading", name=title)).to_be_visible()
        expect(owner_page.get_by_text("这是你发布的信息")).to_be_visible()
        assert owner_contact not in owner_page.locator("body").inner_text()
        result["itemId"] = item_id
        result["itemUrl"] = item_url
        steps.append({"step": "发布寻物信息且公开页隐藏联系方式", "status": "PASS"})

        found_title = f"端到端测试蓝色票夹（拾获）-{run_id}"
        found_response = owner_page.request.post(
            f"{BASE_URL}/api/items",
            headers={"x-user-id": match_id},
            data={
                "type": "found",
                "title": found_title,
                "category": "证件卡包",
                "location": "端到端测试楼 3 层",
                "occurredAt": datetime.now().astimezone().isoformat(),
                "description": (
                    "拾到一只蓝色布面票夹，角落有白色月亮刺绣，"
                    "内有一张空白便签。"
                ),
                "contactOwner": match_contact,
                "imageUrls": [],
            },
        )
        assert found_response.ok
        owner_page.reload(wait_until="networkidle")
        expect(owner_page.get_by_role("heading", name=found_title)).to_be_visible()
        expect(
            owner_page.get_by_text("名称包含相近特征").first
        ).to_be_visible()
        owner_page.screenshot(
            path=str(OUT_DIR / "auto-match.png"),
            full_page=True,
        )
        steps.append({"step": "详情页自动匹配相反类型信息", "status": "PASS"})

        applicant_context = browser.new_context(
            viewport={"width": 390, "height": 844}
        )
        applicant_context.add_init_script(
            "localStorage.setItem('guixun-anonymous-user-id', "
            f"'{applicant_id}')"
        )
        applicant_page = applicant_context.new_page()
        watch_errors("applicant", applicant_page, errors)
        applicant_page.goto(item_url, wait_until="networkidle")
        expect(
            applicant_page.get_by_role("heading", name="我拾到了它")
        ).to_be_visible()
        assert owner_contact not in applicant_page.locator("body").inner_text()
        applicant_page.get_by_label("物品特征与说明").fill(
            "票夹内页右下角写着测试标记 M-41，拉链头有一点磨损。"
        )
        applicant_page.get_by_label("你的联系方式").fill(applicant_contact)
        applicant_page.get_by_role("button", name="提交认领申请").click()
        expect(
            applicant_page.get_by_text("申请已送达。", exact=True)
        ).to_be_visible()
        applicant_page.screenshot(
            path=str(OUT_DIR / "applicant-success.png"),
            full_page=True,
        )
        steps.append({"step": "另一临时身份提交认领申请", "status": "PASS"})

        owner_page.goto(f"{BASE_URL}/me", wait_until="networkidle")
        expect(owner_page.get_by_role("heading", name=title)).to_be_visible()
        expect(owner_page.get_by_text(applicant_contact)).to_be_visible()
        expect(owner_page.get_by_text(owner_contact)).to_have_count(0)
        owner_page.get_by_role("button", name="标记已联系").click()
        expect(
            owner_page.get_by_text("发布者已联系", exact=True)
        ).to_be_visible()
        owner_page.screenshot(
            path=str(OUT_DIR / "owner-dashboard.png"),
            full_page=True,
        )
        steps.append({"step": "发布者查看申请并标记已联系", "status": "PASS"})

        owner_page.on("dialog", lambda dialog: dialog.accept())
        owner_page.get_by_role("button", name="关闭信息").click()
        expect(owner_page.get_by_text("已关闭", exact=True).first).to_be_visible()
        steps.append({"step": "发布者关闭信息", "status": "PASS"})

        applicant_page.goto(BASE_URL, wait_until="networkidle")
        applicant_page.get_by_placeholder("搜索物品名称、描述或地点").fill(title)
        applicant_page.get_by_role("button", name="寻物", exact=True).click()
        expect(
            applicant_page.get_by_role("heading", name=title, exact=True)
        ).to_have_count(0)
        applicant_page.screenshot(
            path=str(OUT_DIR / "closed-search.png"),
            full_page=True,
        )
        steps.append({"step": "关闭信息退出默认检索结果", "status": "PASS"})

        browser.close()

    result["finishedAt"] = now_iso()
    result["screenshotCount"] = len(list(OUT_DIR.glob("*.png")))
    if errors:
        result["failureReason"] = "浏览器控制台或页面运行错误"
    else:
        result["status"] = "PASS"
    REPORT_PATH.write_text(
        json.dumps(result, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
