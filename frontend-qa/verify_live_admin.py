#!/usr/bin/env python3
"""对**正在运行的服务**做一次真实浏览器确认（只读，不改数据）。

与 admin_e2e.py 的区别：那个起临时服务与临时数据库做自动化回归；
这个直接连 3001 上你正在用的服务，确认管理页在真实数据下能正常打开。
"""
from __future__ import annotations

import asyncio
import base64
import json
import pathlib
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

import websockets

CHROME = pathlib.Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
ROOT = pathlib.Path(__file__).resolve().parents[1]
TARGET = "http://127.0.0.1:3001/admin"
DEBUG_PORT = 9334


def wait_for_port(port: int, timeout: float = 30.0) -> bool:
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
                    raise RuntimeError(f"{method}: {raw['error']}")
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
        data = await self.send(
            "Page.captureScreenshot", format="png", captureBeyondViewport=True
        )
        path.write_bytes(base64.b64decode(data["data"]))


async def main() -> int:
    token = sys.argv[1] if len(sys.argv) > 1 else ""
    if not token:
        print("用法: verify_live_admin.py <ADMIN_TOKEN>")
        return 2

    with urllib.request.urlopen("http://127.0.0.1:3001/api/health", timeout=8) as r:
        assert json.loads(r.read().decode())["ok"] is True
    print("  ✓ 服务在 3001 上运行")

    out = ROOT / "frontend-qa" / "admin-e2e" / "live-dashboard.png"
    profile = pathlib.Path(tempfile.mkdtemp(prefix="guixun-live-chrome-"))
    chrome = subprocess.Popen(
        [
            str(CHROME),
            "--headless=new",
            f"--remote-debugging-port={DEBUG_PORT}",
            f"--user-data-dir={profile}",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-gpu",
            "--hide-scrollbars",
            "--window-size=1440,1100",
            "about:blank",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        if not wait_for_port(DEBUG_PORT):
            print("  ✗ Chrome 未就绪")
            return 1

        with urllib.request.urlopen(
            f"http://127.0.0.1:{DEBUG_PORT}/json/version", timeout=10
        ) as r:
            browser_ws = json.loads(r.read().decode())["webSocketDebuggerUrl"]
        async with websockets.connect(browser_ws, max_size=None) as ws:
            cdp = Cdp(ws)
            made = await cdp.send("Target.createTarget", url=TARGET)
            target_id = made["targetId"]

        with urllib.request.urlopen(
            f"http://127.0.0.1:{DEBUG_PORT}/json/list", timeout=10
        ) as r:
            targets = json.loads(r.read().decode())
        page_ws = next(t["webSocketDebuggerUrl"] for t in targets if t["id"] == target_id)

        async with websockets.connect(page_ws, max_size=None) as ws:
            cdp = Cdp(ws)
            await cdp.send("Page.enable")
            await cdp.send("Runtime.enable")

            # 注入口令进入管理页
            await cdp.evaluate(
                "localStorage.setItem('guixun-admin-token', "
                + json.dumps(token)
                + "); 'ok'"
            )
            await cdp.send("Page.navigate", url=TARGET)
            await asyncio.sleep(4.0)

            heading = await cdp.evaluate(
                "document.querySelector('.admin-header__title')?.textContent ?? ''"
            )
            stats = await cdp.evaluate(
                """
                [...document.querySelectorAll('.admin-stat')].map(
                  (el) => el.querySelector('.admin-stat__label').textContent
                    + '=' + el.querySelector('.admin-stat__value').textContent
                ).join('  ')
                """
            )
            rows = await cdp.evaluate(
                "document.querySelectorAll('.admin-table tbody tr').length"
            )
            statuses = await cdp.evaluate(
                """
                [...document.querySelectorAll('.admin-table tbody tr')].map(
                  (tr) => tr.children[2].textContent.trim()
                ).join(', ')
                """
            )
            api_base = await cdp.evaluate(
                "document.querySelector('.admin-alert--error')?.textContent ?? ''"
            )

            print(f"  · 标题: {heading!r}")
            print(f"  · 统计: {stats}")
            print(f"  · 表格行数: {rows}")
            print(f"  · 各行状态: {statuses}")
            if api_base:
                print(f"  · 页面报错: {api_base.strip()[:120]!r}")

            await cdp.screenshot(out)
            print(f"  ✓ 截图: {out}")
            # 判定「管理页是否可用」而不是「库里有没有数据」：
            # 数据库被清空后行数就是 0，那是正常状态，不该报失败。
            # 真正要确认的是页面渲染出了管理后台、且没有请求报错。
            ok = heading == "管理后台" and not api_base
            return 0 if ok else 1
    finally:
        chrome.terminate()
        for _ in range(20):
            if chrome.poll() is not None:
                break
            time.sleep(0.25)
        else:
            chrome.kill()
        import shutil

        shutil.rmtree(profile, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
