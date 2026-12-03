#!/usr/bin/env python3
"""管理页的真实浏览器端到端验证。

用系统 Chrome 的无头模式 + CDP 驱动：
  1. 用临时数据库与临时上传目录起一个 API，并注入一个已知的管理口令；
  2. 无头 Chrome 打开 /admin，先看登录页；
  3. 写入 localStorage 里的口令后重新加载，看管理页主体；
  4. 切到「认领申请」标签再截一张。

只读地验证界面能渲染、能通过口令、能拉到数据；不碰仓库里的真实数据库。
"""
from __future__ import annotations

import asyncio
import base64
import json
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

import websockets

CHROME = pathlib.Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
ROOT = pathlib.Path(__file__).resolve().parents[1]
ADMIN_TOKEN = "e2e-admin-token-0123456789abcdef"
PORT = 3199
DEBUG_PORT = 9333

HARNESS = ROOT / "scripts" / ".tmp-admin-e2e-server.mjs"


def wait_for_port(port: int, timeout: float = 40.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        with socket.socket() as sock:
            sock.settimeout(0.4)
            if sock.connect_ex(("127.0.0.1", port)) == 0:
                return True
        time.sleep(0.25)
    return False


class Cdp:
    def __init__(self, ws) -> None:
        self.ws = ws
        self.next_id = 0

    async def send(self, method: str, **params):
        self.next_id += 1
        message_id = self.next_id
        await self.ws.send(
            json.dumps({"id": message_id, "method": method, "params": params})
        )
        while True:
            raw = json.loads(await self.ws.recv())
            if raw.get("id") == message_id:
                if "error" in raw:
                    raise RuntimeError(f"{method} 失败: {raw['error']}")
                return raw.get("result", {})

    async def evaluate(self, expression: str):
        result = await self.send(
            "Runtime.evaluate",
            expression=expression,
            returnByValue=True,
            awaitPromise=True,
        )
        return result.get("result", {}).get("value")

    async def screenshot(self, path: pathlib.Path) -> None:
        result = await self.send(
            "Page.captureScreenshot", format="png", captureBeyondViewport=True
        )
        path.write_bytes(base64.b64decode(result["data"]))


async def main() -> int:
    out_dir = ROOT / "frontend-qa" / "admin-e2e"
    out_dir.mkdir(parents=True, exist_ok=True)

    temporary = pathlib.Path(tempfile.mkdtemp(prefix="guixun-admin-e2e-"))

    # 注意：不能用 json.dumps 生成路径——它默认把中文转义成 \uXXXX，
    # 会破坏 file:// 模块说明符（实测报 SyntaxError: Unexpected token 'import'）。
    def literal(value: str) -> str:
        return '"' + value.replace("\\", "/") + '"'

    HARNESS.write_text(
        f"""
import {{ createAdminAuthService }} from {literal((ROOT / "apps/api/src/admin-auth.ts").as_uri())};
import {{ buildServer }} from {literal((ROOT / "apps/api/src/server.ts").as_uri())};

const app = await buildServer({{
  databasePath: {literal(str(temporary / "e2e.sqlite"))},
  uploadsDir: {literal(str(temporary / "uploads"))},
  webDistDir: {literal(str(ROOT / "apps/web/dist"))},
  seed: true,
  adminAuth: createAdminAuthService({{ ADMIN_TOKEN: {literal(ADMIN_TOKEN)} }})
}});

// 种一条认领申请，让「认领申请」标签有真实数据可渲染。
const list = await app.inject({{ method: "GET", url: "/api/items" }});
const first = list.json().items[0];
if (first) {{
  await app.inject({{
    method: "POST",
    url: `/api/items/${{first.id}}/claims`,
    headers: {{ "x-user-id": "e2e-claimant-user" }},
    payload: {{
      description: "这是我丢的那只耳机盒，左侧有一道明显的划痕，可以核对。",
      contact: "13700000009"
    }}
  }});
}}

await app.listen({{ port: {PORT}, host: "127.0.0.1" }});
console.log("E2E_SERVER_READY");
""",
        encoding="utf-8",
    )

    server = subprocess.Popen(
        ["node", "--import", "tsx", str(HARNESS)],
        cwd=str(ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    chrome_profile = temporary / "chrome"
    chrome = None
    try:
        if not wait_for_port(PORT):
            server.terminate()
            try:
                output = server.communicate(timeout=10)[0]
            except subprocess.TimeoutExpired:
                server.kill()
                output = server.communicate()[0]
            print("  ✗ API 未能在超时内启动，服务输出：")
            for line in (output or "").splitlines():
                print(f"      {line}")
            return 1
        print(f"  ✓ 临时 API 已启动（端口 {PORT}），数据库在临时目录")

        # 先确认接口层的契约，界面之后再验。
        request = urllib.request.Request(
            f"http://127.0.0.1:{PORT}/api/admin/items",
            headers={"Authorization": f"Bearer {ADMIN_TOKEN}"},
        )
        with urllib.request.urlopen(request, timeout=10) as response:
            payload = json.loads(response.read().decode("utf-8"))
        print(f"  ✓ 管理接口返回 {len(payload['items'])} 条")

        chrome = subprocess.Popen(
            [
                str(CHROME),
                "--headless=new",
                f"--remote-debugging-port={DEBUG_PORT}",
                f"--user-data-dir={chrome_profile}",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-gpu",
                "--hide-scrollbars",
                "--window-size=1440,1000",
                "about:blank",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if not wait_for_port(DEBUG_PORT):
            print("  ✗ Chrome 调试端口未就绪")
            return 1

        with urllib.request.urlopen(
            f"http://127.0.0.1:{DEBUG_PORT}/json/version", timeout=10
        ) as response:
            browser_ws = json.loads(response.read().decode("utf-8"))[
                "webSocketDebuggerUrl"
            ]

        async with websockets.connect(browser_ws, max_size=None) as ws:
            cdp = Cdp(ws)
            target = await cdp.send(
                "Target.createTarget", url=f"http://127.0.0.1:{PORT}/admin"
            )
            target_id = target["targetId"]

        with urllib.request.urlopen(
            f"http://127.0.0.1:{DEBUG_PORT}/json/list", timeout=10
        ) as response:
            targets = json.loads(response.read().decode("utf-8"))
        page_ws = next(
            t["webSocketDebuggerUrl"] for t in targets if t["id"] == target_id
        )

        async with websockets.connect(page_ws, max_size=None) as ws:
            cdp = Cdp(ws)
            await cdp.send("Page.enable")
            await cdp.send("Runtime.enable")

            # 1) 登录页
            await asyncio.sleep(2.5)
            title = await cdp.evaluate("document.title")
            login_text = await cdp.evaluate(
                "document.querySelector('.admin-login__title')?.textContent ?? ''"
            )
            print(f"  · 登录页标题: {login_text!r}")
            await cdp.screenshot(out_dir / "01-login.png")

            # 2) 写入口令后重新加载，进入管理页主体
            await cdp.evaluate(
                f"localStorage.setItem('guixun-admin-token', {json.dumps(ADMIN_TOKEN)}); 'ok'"
            )
            await cdp.send("Page.reload", ignoreCache=True)
            await asyncio.sleep(4.0)

            heading = await cdp.evaluate(
                "document.querySelector('.admin-header__title')?.textContent ?? ''"
            )
            rows = await cdp.evaluate(
                "document.querySelectorAll('.admin-table tbody tr').length"
            )
            stat_cards = await cdp.evaluate(
                "document.querySelectorAll('.admin-stat').length"
            )
            alert = await cdp.evaluate(
                "document.querySelector('.admin-alert')?.textContent ?? ''"
            )
            print(f"  · 管理页标题: {heading!r}")
            print(f"  · 统计卡片: {stat_cards} 个")
            print(f"  · 表格数据行: {rows} 行")
            if alert:
                print(f"  · 页面提示: {alert.strip()[:120]!r}")
            await cdp.screenshot(out_dir / "02-dashboard.png")

            # 3) 打开编辑弹窗
            opened = await cdp.evaluate(
                """
                (() => {
                  const btn = document.querySelector('.admin-table tbody tr .admin-link');
                  if (!btn) return false;
                  btn.click();
                  return true;
                })()
                """
            )
            await asyncio.sleep(2.0)
            dialog_title = await cdp.evaluate(
                "document.querySelector('.admin-dialog__head h2')?.textContent ?? ''"
            )
            field_count = await cdp.evaluate(
                "document.querySelectorAll('.admin-dialog .admin-input').length"
            )
            print(f"  · 点击条目: {opened}  弹窗: {dialog_title!r}  表单控件: {field_count} 个")
            await cdp.screenshot(out_dir / "03-edit-dialog.png")

            await cdp.evaluate(
                "document.querySelector('.admin-dialog__head .admin-button')?.click(); 'ok'"
            )
            await asyncio.sleep(1.0)

            # 4) 切到认领申请
            await cdp.evaluate(
                """
                (() => {
                  const tabs = [...document.querySelectorAll('.admin-tab')];
                  const claims = tabs.find((t) => t.textContent.includes('认领申请'));
                  claims?.click();
                  return Boolean(claims);
                })()
                """
            )
            await asyncio.sleep(1.5)
            claims_text = await cdp.evaluate(
                "document.querySelector('.admin-panel')?.textContent?.trim().slice(0, 80) ?? ''"
            )
            print(f"  · 认领页: {claims_text!r}")
            await cdp.screenshot(out_dir / "04-claims.png")

            # 5) 口令错误时必须留在登录页
            await cdp.evaluate(
                "localStorage.setItem('guixun-admin-token', 'definitely-wrong-token'); 'ok'"
            )
            await cdp.send("Page.reload", ignoreCache=True)
            await asyncio.sleep(3.0)
            still_login = await cdp.evaluate(
                "Boolean(document.querySelector('.admin-login__title'))"
            )
            error_text = await cdp.evaluate(
                "document.querySelector('.admin-alert--error')?.textContent ?? ''"
            )
            print(f"  · 错误口令后仍在登录页: {still_login}  提示: {error_text.strip()[:60]!r}")
            await cdp.screenshot(out_dir / "05-wrong-token.png")

    finally:
        if chrome is not None:
            chrome.terminate()
        server.terminate()
        try:
            server.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server.kill()
        shutil.rmtree(temporary, ignore_errors=True)
        HARNESS.unlink(missing_ok=True)

    print(f"\n  截图已写入 {out_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
