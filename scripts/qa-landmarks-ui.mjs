/**
 * 用无头 Chrome 走一遍地点字典管理界面，并截图。
 *
 * 目的不是「接口能通」——那已经有用例覆盖了。这里要验证的是**界面真的能用**：
 * 登录、切到地点字典、列表渲染、表单校验拦得住越界坐标、保存后立刻生效。
 *
 * 用 CDP（Chrome DevTools Protocol）而不是装 puppeteer：这个项目里没有
 * 浏览器自动化依赖，为了截几张图装一整套运行时并不划算。
 *
 * ## 它**没有**接进 `npm test`
 *
 * 因为它需要一个装了 Chrome 的图形环境。接进去会让测试在没有浏览器的机器
 * （比如 CI 容器）上整片变红，而红的理由与代码无关 —— 那种红灯会训练人
 * 忽略测试结果，比不跑更糟。所以它是一条**手动**的验收命令。
 *
 * ## 用法
 *
 * 1. 起一个本地 API（指向一个可写的测试库）：
 *
 *      MYSQL_DATABASE=lost_and_found_test ADMIN_TOKEN=qa-console-token-1234567890 \
 *      LOGIN_REQUIRED=0 PORT=3100 SEED=1 npm run dev -w @guixun/api
 *
 * 2. 跑本脚本：
 *
 *      node scripts/qa-landmarks-ui.mjs
 *
 * 截图落在 `frontend-qa/admin/landmarks/`。
 * 应用地址、口令、输出目录可分别用 QA_APP / QA_TOKEN / QA_OUT 覆盖。
 *
 * 注意它**会往目标库里写数据**（新增一个地点、发一条信息）。请指向测试库。
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const CHROME =
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const APP = process.env.QA_APP ?? "http://127.0.0.1:3100/admin";
const TOKEN = process.env.QA_TOKEN ?? "qa-console-token-1234567890";
/**
 * 输出目录跟随项目已有的前端验收约定（`frontend-qa/`），
 * 与 `run_system_chrome_qa.py` 的截图落在同一个父目录下，
 * 免得每个脚本各自发明一个目录名。
 */
const OUT =
  process.env.QA_OUT ?? path.resolve("frontend-qa/admin/landmarks");

const profile = mkdtempSync(path.join(os.tmpdir(), "guixun-chrome-"));
const port = 9333;

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--window-size=1280,900",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "about:blank"
  ],
  { stdio: "ignore" }
);

/** 等到调试端口可用。 */
async function waitForDevTools() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return;
    } catch {
      // 还没起来
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Chrome 调试端口没有在预期时间内就绪");
}

/** 一个极简的 CDP 客户端。 */
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();

    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        const { resolve: done, reject: fail } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) fail(new Error(JSON.stringify(message.error)));
        else done(message.result);
      }
    });
    socket.addEventListener("error", reject);
    socket.addEventListener("open", () =>
      resolve({
        send(method, params = {}) {
          const id = nextId++;
          return new Promise((done, fail) => {
            pending.set(id, { resolve: done, reject: fail });
            socket.send(JSON.stringify({ id, method, params }));
          });
        },
        close: () => socket.close()
      })
    );
  });
}

/** 在页面里求值。 */
async function evaluate(client, expression) {
  const result = await client.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (result.exceptionDetails) {
    throw new Error(
      `页面内求值失败：${result.exceptionDetails.text} ${
        result.exceptionDetails.exception?.description ?? ""
      }`
    );
  }
  return result.result.value;
}

async function screenshot(client, name) {
  const result = await client.send("Page.captureScreenshot", { format: "png" });
  const file = path.join(OUT, `${name}.png`);
  writeFileSync(file, Buffer.from(result.data, "base64"));
  console.log(`  截图 → ${file}`);
  return file;
}

/** 轮询等待页面上出现某段文字。 */
async function waitForText(client, needle, timeoutMs = 12_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const found = await evaluate(
      client,
      `document.body.innerText.includes(${JSON.stringify(needle)})`
    );
    if (found) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

const results = [];

async function main() {
  mkdirSync(OUT, { recursive: true });
  await waitForDevTools();

  const target = await (
    await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(APP)}`, {
      method: "PUT"
    })
  ).json();
  const client = await connect(target.webSocketDebuggerUrl);
  await client.send("Page.enable");
  await client.send("Runtime.enable");

  // 等页面骨架出现。
  await new Promise((resolve) => setTimeout(resolve, 2500));

  // ---- 登录 ----
  const loginVisible = await evaluate(
    client,
    `!!document.querySelector('.admin-login')`
  );
  if (loginVisible) {
    await evaluate(
      client,
      `(function(){
        var input = document.querySelector('.admin-login input');
        var setter = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, ${JSON.stringify(TOKEN)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('.admin-login form').requestSubmit();
        return true;
      })()`
    );
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  results.push(["登录", await waitForText(client, "管理后台")]);

  // ---- 切到地点字典 ----
  await evaluate(
    client,
    `(function(){
      var tabs = Array.from(document.querySelectorAll('.admin-tab'));
      var target = tabs.find(function(t){ return t.innerText.includes('地点字典'); });
      if (!target) return false;
      target.click();
      return true;
    })()`
  );
  results.push(["切到地点字典", await waitForText(client, "这里维护的是")]);
  await screenshot(client, "01-landmark-list");

  const rowCount = await evaluate(
    client,
    `document.querySelectorAll('.admin-table tbody tr').length`
  );
  results.push([`列表渲染出 ${rowCount} 行`, rowCount > 60]);

  // ---- 打开新增表单，故意填一个越界坐标 ----
  await evaluate(
    client,
    `(function(){
      var buttons = Array.from(document.querySelectorAll('.admin-toolbar button, .landmark-toolbar button'));
      var target = buttons.find(function(b){ return b.innerText.includes('新增地点'); });
      target.click();
      return true;
    })()`
  );
  await waitForText(client, "新增地点");

  await evaluate(
    client,
    `(function(){
      function fill(label, value){
        var fields = Array.from(document.querySelectorAll('.landmark-form .admin-field'));
        var field = fields.find(function(f){ return f.innerText.includes(label); });
        var input = field.querySelector('input');
        var setter = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      fill('地点名', 'QA 测试厅');
      fill('纬度', '29.65');
      fill('经度', '91.13');
      return true;
    })()`
  );

  await evaluate(
    client,
    `document.querySelector('.landmark-form form, form.landmark-form').requestSubmit()`
  );
  await new Promise((resolve) => setTimeout(resolve, 600));

  const boundsError = await evaluate(
    client,
    `(function(){
      var alert = document.querySelector('.admin-alert--error');
      return alert ? alert.innerText : '';
    })()`
  );
  results.push([`越界坐标被拦（提示：${boundsError}）`, boundsError.includes("超出校园范围")]);
  await screenshot(client, "02-bounds-rejected");

  // ---- 改成合法坐标并保存 ----
  await evaluate(
    client,
    `(function(){
      function fill(label, value){
        var fields = Array.from(document.querySelectorAll('.landmark-form .admin-field'));
        var field = fields.find(function(f){ return f.innerText.includes(label); });
        var input = field.querySelector('input');
        var setter = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      fill('纬度', '40.0055');
      fill('经度', '116.3311');
      fill('别名', 'QA 验收厅，qa-hall');
      return true;
    })()`
  );
  await evaluate(
    client,
    `document.querySelector('.landmark-form form, form.landmark-form').requestSubmit()`
  );
  await new Promise((resolve) => setTimeout(resolve, 1200));

  results.push(["保存后出现成功提示", await waitForText(client, "已新增地点")]);
  const appears = await evaluate(
    client,
    `document.body.innerText.includes('QA 测试厅')`
  );
  results.push(["新地点出现在列表里", appears]);
  await screenshot(client, "03-after-save");

  // ---- 验证立刻生效：发一条信息用它作为地点，看是否拿到坐标 ----
  const published = await evaluate(
    client,
    `(async function(){
      var response = await fetch('/api/admin/items', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + ${JSON.stringify(TOKEN)}
        },
        body: JSON.stringify({
          type: 'found',
          title: '在 QA 测试厅拾到一把钥匙',
          category: '钥匙',
          location: 'QA 验收厅',
          description: '这是一条用于验收地点字典的测试数据。',
          contactOwner: '13800000000',
          occurredAt: new Date().toISOString()
        })
      });
      if (!response.ok) return { error: await response.text() };
      var created = await response.json();
      var detail = await (await fetch('/api/admin/items/' + created.id, {
        headers: { 'Authorization': 'Bearer ' + ${JSON.stringify(TOKEN)} }
      })).json();
      return {
        latitude: detail.latitude,
        longitude: detail.longitude,
        source: detail.coordinateSource
      };
    })()`
  );
  results.push([
    `新地点立刻可用于自动匹配（${JSON.stringify(published)}）`,
    published.latitude === 40.0055 && published.source === "dictionary"
  ]);

  client.close();
  chrome.kill();

  console.log("");
  let failed = 0;
  for (const [label, ok] of results) {
    console.log(`  ${ok ? "✔" : "✖"} ${label}`);
    if (!ok) failed += 1;
  }
  console.log("");
  console.log(`  界面验收：${results.length - failed}/${results.length} 项通过`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error("  验收失败：", error.message);
  chrome.kill();
  process.exit(1);
});
