"""把管理后台「新建信息」表单跑起来并截图。

用 Python 而不是 Node：Playwright 在本机是 Python 包，Node 侧没有安装
（`location-shot.py` 也是同样的原因）。

## 为什么要真跑一遍，而不是只看 diff

表单是最容易「代码看着对、实际不能用」的地方：字段错位、必填项没标、
弹窗被顶出视口、按钮点不到。这些在 diff 里全都看不出来。

做法：让 `admin-shot-db.mjs` 建一个干净的测试库，起一个真 API（Fastify
顺带托管 `apps/web/dist` 的构建产物），用 Playwright 打开真实页面、
注入管理口令，截出五个状态。

## 关于库的权限

不能自己 `CREATE DATABASE`。本机 MariaDB 上 `app` 用户的授权是按库名
模式给的：

    GRANT ALL PRIVILEGES ON `lf_test_%`.* TO `app`

所以库名必须落在 `lf_test_%` 内，否则建表时直接失败：

    REFERENCES command denied to user 'app' for table `...`.`items`

（只有外键需要 REFERENCES，报错落在建表语句上，看着像 SQL 写错了。）
复用 `createTestDatabase` 正好满足这个模式。

## 为什么不用 getByLabel

Playwright 的 `getByLabel` 按 label 元素的**全部文本**匹配，而「地点」
那一栏的 label 里包着提示文字（「填校园里的地名…」），于是
`getByLabel("地点")` 匹配不上 —— 这类失败看起来像「表单坏了」，
实际是选择器写错。这里改成按可见文字筛选后再取控件。
"""

from __future__ import annotations

import json
import pathlib
import subprocess
import os
import sys
import time

from playwright.sync_api import sync_playwright

repo_root = pathlib.Path(__file__).resolve().parent.parent
api_dir = repo_root / "apps" / "api"
out_dir = repo_root / "frontend-qa" / "admin"

PORT = 3199
BASE = f"http://127.0.0.1:{PORT}"


def fresh_database() -> dict:
    """建一个干净库，返回连接参数。

    子进程的 stdout 被管道捕获 —— 本仓库里 `location-shot.py` 附近的脚本
    已经在用这种方式跑 Node，所以走同一条路。
    """
    result = subprocess.run(
        ["node", "--import", "tsx", "scripts/admin-shot-db.mjs"],
        cwd=repo_root,
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(
            "建库失败（检查本机 MySQL 是否启动：npm run db:start）\n"
            f"stdout: {result.stdout}\nstderr: {result.stderr}"
        )
    return json.loads(result.stdout)


def start_server(db: dict) -> subprocess.Popen:
    """起服务，**不改动 ADMIN_TOKEN**。

    这里刻意不注入自己的口令，而是让服务读项目根目录的 `.env`。
    原因：Windows 上跨进程传环境变量时非 ASCII 内容容易在编码环节出岔子，
    而 `.env` 里的口令本来就是可用的。少一个变量传递，就少一类
    「本地看得见、子进程看不见」的怪现象 —— 这个坑我踩过一次：
    页面显示「服务端还没有配置管理口令」，而手工在同端口复现时又是正常的。
    """
    env = {
        **os.environ,
        "PORT": str(PORT),
        "HOST": "127.0.0.1",
        "LOGIN_REQUIRED": "0",
        "MYSQL_ADDRESS": db["address"],
        "MYSQL_USERNAME": db["username"],
        "MYSQL_PASSWORD": db["password"],
        "MYSQL_DATABASE": db["name"],
    }
    env.pop("ADMIN_TOKEN", None)
    return subprocess.Popen(
        ["node", "--import", "tsx", "src/index.ts"],
        cwd=api_dir,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )


def wait_for_server(server: subprocess.Popen) -> None:
    import urllib.error
    import urllib.request

    for _ in range(60):
        try:
            with urllib.request.urlopen(f"{BASE}/api/health", timeout=2) as response:
                if response.status == 200:
                    return
        except (urllib.error.URLError, OSError):
            pass
        if server.poll() is not None:
            output = server.stdout.read() if server.stdout else ""
            raise RuntimeError(f"API 启动即退出：\n{output}")
        time.sleep(0.5)
    raise RuntimeError("API 未能在 30 秒内启动")


def read_env_token() -> str:
    """从项目根目录的 `.env` 里读 `ADMIN_TOKEN`。

    页面要注入一个口令才能进管理页，而这个口令必须与服务端读到的一致 ——
    两边各写一份必然漂移。这里从同一处来源取。
    """
    env_path = repo_root / ".env"
    if not env_path.exists():
        raise RuntimeError(
            "项目根目录没有 .env；管理页需要 ADMIN_TOKEN（至少 8 位）才能启用。"
            "可以用 `npm run admin:token` 生成一个。"
        )
    for line in env_path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if stripped.startswith("ADMIN_TOKEN="):
            return stripped.split("=", 1)[1].strip()
    raise RuntimeError(".env 里没有 ADMIN_TOKEN，管理页不会启用。")


def main() -> None:
    token = read_env_token()
    if len(token) < 8:
        raise RuntimeError(f".env 里的 ADMIN_TOKEN 太短（{len(token)} 位），管理页不会启用。")
    db = fresh_database()
    print(f"  测试库：{db['name']}")
    server = start_server(db)
    try:
        wait_for_server(server)
        print("  API 已启动")
        capture(token)
    finally:
        server.terminate()
        try:
            server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            server.kill()


def capture(token: str) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    shots: list[str] = []

    with sync_playwright() as playwright:
        # 走系统已装的 Chrome，不依赖 Playwright 自带浏览器。
        browser = playwright.chromium.launch(channel="chrome")
        # 管理页是桌面布局，用桌面视口；2 倍像素密度为了让文字边缘可读。
        page = browser.new_page(
            viewport={"width": 1280, "height": 900}, device_scale_factor=2
        )

        # 管理口令存在 localStorage，必须先注入再进页面，否则会停在登录页。
        page.add_init_script(
            "window.localStorage.setItem('guixun-admin-token', %s);" % json.dumps(token)
        )

        def shot(name: str) -> None:
            page.screenshot(path=str(out_dir / name))
            shots.append(name)
            print(f"  OK frontend-qa/admin/{name}")

        def field(label: str, kind: str = "input"):
            """按字段名定位控件（避免 getByLabel 的整段文本匹配问题）。"""
            return (
                page.locator("label.admin-field")
                .filter(has_text=label)
                .locator(kind)
                .first
            )

        page.goto(f"{BASE}/admin", wait_until="networkidle")
        try:
            page.wait_for_selector(".admin-header__title", timeout=15000)
        except Exception:
            # 没进管理页时，先把现场存下来再报错 ——
            # 否则只能看到「超时」这一句，完全不知道是登录页、白屏还是报错。
            page.screenshot(path=str(out_dir / "admin-DEBUG-not-dashboard.png"))
            print("  !! 未进入管理页，已存 admin-DEBUG-not-dashboard.png")
            print("  页面文本：")
            print("    " + page.inner_text("body")[:1200].replace("\n", "\n    "))
            print(f"  当前地址：{page.url}")
            raise
        shot("admin-list.png")

        # 新建入口
        page.get_by_role("button", name="新建信息").click()
        page.wait_for_selector(".admin-dialog", timeout=10000)
        shot("admin-create-empty.png")

        # 故意只填地点文字、不填坐标：验证「自动匹配地址」是后端的默认行为，
        # 而不是要运营自己去查经纬度。
        field("类型", "select").select_option("found")
        field("名称").fill("拾到一只深蓝色保温杯")
        field("地点").fill("图书馆南门伞架")
        field("联系方式").fill("13800000000")
        field("详细描述", "textarea").fill(
            "在图书馆南门伞架上拾到一只深蓝色保温杯，杯身贴有一枚校徽贴纸。"
        )
        shot("admin-create-filled.png")

        page.get_by_role("button", name="创建").click()
        page.wait_for_selector("text=拾到一只深蓝色保温杯", timeout=15000)
        shot("admin-list-after-create.png")

        # 必填留空时提交：应当出现报错，而不是静默成功。
        page.get_by_role("button", name="新建信息").click()
        page.wait_for_selector(".admin-dialog", timeout=10000)
        page.get_by_role("button", name="创建").click()
        # 必填留空时提交：报错必须**在弹窗内**显示。
        #
        # 只等 `.admin-alert--error` 不够：页面顶部那条横幅也能满足它。
        # 这里明确要求报错出现在弹窗里 —— 用户提交失败时视线就在那儿，
        # 顶部横幅会被弹窗遮住，等于「点了创建什么都没发生」。
        #
        # 提交失败后弹窗**保持打开**（这是对的：用户要改完再交），所以
        # 这里直接复用当前这个弹窗，不要再点一次「新建信息」——
        # 那个按钮此时被遮罩挡着，Playwright 会一直等到超时，
        # 报出来的是「元素不稳定」，很容易误读成页面在抽搐。
        page.wait_for_selector(".admin-dialog", timeout=10000)
        page.get_by_role("button", name="创建").click()
        page.wait_for_selector(".admin-dialog .admin-alert--error", timeout=10000)
        shot("admin-create-error.png")

        browser.close()

    print("\n  产出（frontend-qa/admin/）：")
    for name in shots:
        print(f"    {name}")


if __name__ == "__main__":
    main()

