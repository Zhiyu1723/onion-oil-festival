/**
 * 在微信开发者工具的自动化环境里真正「跑」一遍小程序。
 *
 * 这补上了静态校验完全覆盖不到的部分：在真实运行环境里执行代码、调用 wx API、
 * 真实发起网络请求、读取真实页面数据、抓取真实渲染画面。
 *
 * 前置条件：
 *   1. 开发者工具已开启「服务端口」（设置 → 安全设置）
 *   2. 已启动自动化：npm run wechat:auto
 *
 * 用法：
 *   node scripts/wechat-runtime-check.mjs
 *   node scripts/wechat-runtime-check.mjs --shot runtime.png
 *
 * 关于协议：这套自动化接口只实现了很少的方法。经实测可用的是
 *   App.getPageStack / App.getCurrentPage / App.captureScreenshot / App.enableLog
 *   App.callWxMethod({method,args:[对象]})   ← 导航与 wx API 都走它
 *   Page.getData / Page.setData / Page.getElement
 * 而 App.navigateTo / App.reLaunch / Page.callMethod 均未实现，不能使用。
 */
import { writeFileSync } from "node:fs";
import path from "node:path";

function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const AUTO_PORT = Number(option("--auto-port") ?? 9420);
const SHOT_PATH = option("--shot");
const endpoint = `ws://127.0.0.1:${AUTO_PORT}`;
const TIMEOUT = 25000;

function connect() {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    const timer = setTimeout(
      () => reject(new Error(`连接 ${endpoint} 超时`)),
      TIMEOUT
    );
    socket.addEventListener("open", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error(`无法连接 ${endpoint}`));
    });
  });
}

function createClient(socket) {
  let nextId = 1;
  const pending = new Map();

  socket.addEventListener("message", (event) => {
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }
    const resolver = pending.get(payload.id);
    if (resolver) {
      pending.delete(payload.id);
      resolver(payload);
    }
  });

  function call(method, params = {}, timeout = TIMEOUT) {
    const id = nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ timeout: true });
      }, timeout);
      pending.set(id, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  return { call };
}

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(
    `  ${ok ? "OK  " : "FAIL"}  ${name}${detail ? `\n         ${detail}` : ""}`
  );
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  console.log(`连接自动化接口 ${endpoint} …\n`);
  const socket = await connect();
  const { call } = createClient(socket);
  const value = (payload) => payload.result;
  const failedCall = (payload) => Boolean(payload.timeout || payload.error);

  /** 在真实运行环境里调用 wx API。注意必须传对象参数，传字符串会失败。 */
  async function callWx(method, args = []) {
    return call("App.callWxMethod", { method, args });
  }

  /** 用 wx.reLaunch 打开指定页面并等待渲染。 */
  async function openPage(url, waitMs = 3500) {
    const current = await call("App.getCurrentPage");
    const route = String(value(current)?.route ?? "");
    if (!route.endsWith(url)) {
      await callWx("reLaunch", [{ url }]);
      await sleep(waitMs);
    }
    const after = await call("App.getCurrentPage");
    return {
      pageId: value(after)?.pageId,
      route: value(after)?.route
    };
  }

  async function readPageData(pageId) {
    return value(await call("Page.getData", { pageId }))?.data ?? {};
  }

  try {
    // ---- 1. 运行环境 ----
    const stack = await call("App.getPageStack");
    const pages = value(stack)?.pageStack ?? [];
    record(
      "小程序已在真实运行环境中启动",
      pages.length > 0,
      pages.map((page) => page.route).join(" → ") || "页面栈为空"
    );

    // ---- 2. wx.login 在真实环境可用（生产身份链路的前提）----
    const login = await callWx("login");
    const loginCode = value(login)?.result?.code;
    record(
      "wx.login 可获取到 code（真实微信登录前提）",
      Boolean(loginCode),
      loginCode
        ? `code 长度 ${String(loginCode).length}（未打印内容）`
        : JSON.stringify(login).slice(0, 120)
    );

    // ---- 3. 首页：真实网络请求 ----
    const home = await openPage("/pages/home/index");
    const homeData = await readPageData(home.pageId);
    const items = Array.isArray(homeData.items) ? homeData.items : [];
    record(
      "首页真实请求到信息列表（客户端 → API 打通）",
      items.length > 0,
      `items=${items.length}，类别=${homeData.categories?.length ?? 0}，首条="${items[0]?.title ?? items[0]?.id ?? ""}"`
    );
    record(
      "首页无错误状态",
      !homeData.error,
      homeData.error ? String(homeData.error) : `total=${homeData.total}，matchLabel=${homeData.matchLabel}`
    );

    // ---- 4. 页面结构真的渲染出来了 ----
    const element = await call("Page.getElement", {
      pageId: home.pageId,
      selector: "view"
    });
    record(
      "首页真实渲染出页面结构",
      Boolean(value(element)?.elementId),
      value(element) ? `首个节点 <${value(element).tagName}>` : "取不到节点"
    );

    // ---- 5. 直接对 API 发一次真实请求，确认地址与协议 ----
    const health = await callWx("request", [
      {
        url: "http://127.0.0.1:3001/api/health",
        method: "GET"
      }
    ]);
    const healthStatus = value(health)?.result?.statusCode;
    record(
      "运行环境可直连后端 API",
      healthStatus === 200,
      healthStatus
        ? `GET /api/health → ${healthStatus}`
        : JSON.stringify(health).slice(0, 140)
    );

    // ---- 6. 三个页面都能打开 ----
    for (const [url, label] of [
      ["/pages/me/index", "我的"],
      ["/pages/publish/index", "发布"]
    ]) {
      const page = await openPage(url);
      const data = await readPageData(page.pageId);
      const keys = Object.keys(data);
      record(
        `「${label}」页面可打开并载入数据`,
        String(page.route ?? "").endsWith(url) && keys.length > 0,
        `路由=${page.route ?? "?"}，字段=${keys.slice(0, 8).join("、") || "无"}`
      );
    }

    // ---- 7. 详情页：用真实条目 id 打开 ----
    const firstId = items[0]?.id;
    if (firstId) {
      const detail = await openPage(
        `/pages/detail/index?id=${encodeURIComponent(firstId)}`
      );
      const detailData = await readPageData(detail.pageId);
      record(
        "详情页可按真实条目打开",
        String(detail.route ?? "").includes("pages/detail") &&
          Object.keys(detailData).length > 0,
        `路由=${detail.route ?? "?"}，字段=${Object.keys(detailData).slice(0, 8).join("、")}`
      );
    } else {
      record("详情页可按真实条目打开", false, "首页没有条目可用于测试");
    }

    // ---- 8. 回到首页并截图 ----
    await openPage("/pages/home/index");
    await sleep(1500);

    const logEnabled = await call("App.enableLog", {});
    record(
      "已启用运行期日志采集",
      !failedCall(logEnabled),
      failedCall(logEnabled) ? JSON.stringify(logEnabled).slice(0, 60) : ""
    );

    let shot = await call("App.captureScreenshot", {}, 25000);
    if (!value(shot)?.data) {
      await sleep(2000);
      shot = await call("App.captureScreenshot", {}, 25000);
    }
    if (value(shot)?.data) {
      const target = path.resolve(SHOT_PATH ?? "wechat-runtime.png");
      writeFileSync(target, Buffer.from(value(shot).data, "base64"));
      record("已抓取真实渲染画面", true, target);
    } else {
      record("已抓取真实渲染画面", false, "截图接口未返回数据");
    }
  } finally {
    socket.close();
  }

  const failed = results.filter((entry) => !entry.ok);
  console.log(
    `\n${failed.length === 0 ? "运行期检查全部通过" : `运行期检查有 ${failed.length} 项未通过`}（共 ${results.length} 项）`
  );
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(`\n${error.message}`);
  console.error(
    [
      "",
      "无法连接时，请先启动自动化模式：",
      "  npm run wechat:auto",
      "并确认开发者工具已开启「服务端口」（设置 → 安全设置）。"
    ].join("\n")
  );
  process.exit(1);
});
