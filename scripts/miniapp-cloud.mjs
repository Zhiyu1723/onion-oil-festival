#!/usr/bin/env node
/**
 * 切到云托管模式：把云托管环境 ID 写进小程序的 `config.local.ts`。
 *
 * ## 为什么需要它
 *
 * 小程序报「不在以下 request 合法域名列表中」时，**不要**去小程序后台配服务器域名
 * ——那里配不进去：
 *
 *   - 非局域网地址必须配服务器域名，而域名「只支持 https」「不能使用 IP 地址或
 *     localhost」「必须经过 ICP 备案」。`http://101.5.205.116:3001` 这种地址
 *     在白名单里根本没有位置；
 *   - 局域网 IP 反而是例外（基础库 2.4.0 起允许，只要不是手机自己的 IP），
 *     **根本不需要**配白名单。但跳过域名校验只在开发者工具里、以及手机
 *     **打开调试模式**时生效。预览版、体验版、正式版一律强制校验，
 *     于是局域网地址既不需要配、也没法配；
 *   - 云托管走的是微信内网通道，**根本没有域名**可言。
 *
 * 所以只要用到预览/体验/正式版，唯一的解法就是让小程序改走
 * `wx.cloud.callContainer`：官方优势里写明「无需在小程序后台配置服务器域名」。
 * 而它由 `config.local.ts` 的 `cloudEnvId` 是否为空决定。
 *
 * 填上之后开发版、体验版、正式版**都不再需要**「不校验合法域名」，
 * 也不要求手机与电脑在同一 WiFi。
 *
 * 另有一个容易漏的前提：**基础库最低版本要 ≥ 2.23.0**
 * （小程序管理后台 → 设置 → 功能设置 → 基础库最低版本设置）。
 * 版本低了 `callContainer` 不存在。
 *
 * ## 用法
 *
 *   node scripts/miniapp-cloud.mjs                 # 查看当前模式
 *   node scripts/miniapp-cloud.mjs --env prod-1a2b3c
 *   node scripts/miniapp-cloud.mjs --clear         # 切回局域网域名模式
 *
 * 环境 ID 在「微信云托管控制台 → 环境 → 环境设置」里，形如 `prod-1a2b3c`。
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, "..");
const targetFile = path.join(
  repositoryRoot,
  "apps",
  "miniapp",
  "miniprogram",
  "config.local.ts"
);

/** 读一个常量当前的字符串值；读不到返回空串。 */
function readConstant(source, name) {
  const match = source.match(
    new RegExp(`export\\s+const\\s+${name}\\s*=\\s*["']([^"']*)["']`)
  );
  return match?.[1]?.trim() ?? "";
}

/**
 * 云托管环境 ID 形如 `prod-1a2b3c`：字母数字加连字符。
 *
 * 这里做校验不是吹毛求疵：填错的值不会立刻报错，而是等真机请求时才失败，
 * 报的还是「服务不存在」这类和域名无关的信息，很难联想到是环境 ID 写错了。
 */
function looksLikeEnvironmentId(value) {
  return /^[a-z0-9][a-z0-9-]{1,40}$/i.test(value);
}

function parseArguments(argv) {
  const options = { env: "", clear: false, keepLan: false };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--env") {
      options.env = String(argv[index + 1] ?? "").trim();
      index += 1;
    } else if (argv[index] === "--clear") {
      options.clear = true;
    } else if (argv[index] === "--keep-lan") {
      options.keepLan = true;
    }
  }
  return options;
}

const options = parseArguments(process.argv.slice(2));

let source;
try {
  source = readFileSync(targetFile, "utf8");
} catch {
  console.error(
    `找不到 ${path.relative(repositoryRoot, targetFile)}。\n` +
      "请先复制模板：Copy-Item miniprogram\\config.local.example.ts miniprogram\\config.local.ts"
  );
  process.exit(1);
}

const currentEnvId = readConstant(source, "cloudEnvId");
const currentLocalUrl = readConstant(source, "localApiBaseUrl");

// 不带参数：只报告当前模式，方便随时确认自己处在哪条通道上。
if (!options.env && !options.clear) {
  if (currentEnvId) {
    console.log(`当前模式：云托管（cloudEnvId = ${currentEnvId}）`);
    console.log("  请求走 wx.cloud.callContainer，不受合法域名限制。");
  } else {
    console.log("当前模式：域名 / 局域网 HTTP");
    console.log(
      `  localApiBaseUrl = ${currentLocalUrl || "（空，用 config.ts 的默认值）"}`
    );
    console.log(
      "  预览版 / 体验版 / 正式版会强制校验域名，而局域网地址既不需要配、也没法配。"
    );
    console.log("  要消除该提示，切到云托管：");
    console.log("      node scripts/miniapp-cloud.mjs --env <云托管环境ID>");
  }
  process.exit(0);
}

const nextEnvId = options.clear ? "" : options.env;

if (nextEnvId && !looksLikeEnvironmentId(nextEnvId)) {
  console.error(
    `「${nextEnvId}」看起来不是云托管环境 ID。\n` +
      "正确形式形如 prod-1a2b3c，可在「微信云托管控制台 → 环境 → 环境设置」查看。"
  );
  process.exit(1);
}

/**
 * 切到云托管时**默认清掉** `localApiBaseUrl`。
 *
 * 原因不是功能问题，而是发布安全：那个值会被编译进小程序包，而它是本机
 * 局域网地址——一旦带上正式版，等于把内网地址写进了公开代码。清掉也能让
 * `validate:miniapp` 不再提示「有本机地址残留」。
 *
 * 想留一份本机地址方便随时切回局域网调试的，加 `--keep-lan`。
 * 注意两个模式互斥：云托管模式下 `localApiBaseUrl` 完全不生效。
 */
const nextLocalUrl = options.keepLan ? currentLocalUrl : "";
const nextSource = source
  .replace(
    /(export\s+const\s+cloudEnvId\s*=\s*)["'][^"']*["']/,
    `$1${JSON.stringify(nextEnvId)}`
  )
  .replace(
    /(export\s+const\s+localApiBaseUrl\s*=\s*)["'][^"']*["']/,
    `$1${JSON.stringify(nextLocalUrl)}`
  );

if (nextSource === source && !nextSource.includes(JSON.stringify(nextEnvId))) {
  console.error(
    "没有找到可替换的 cloudEnvId 声明，请检查 config.local.ts 是否被改过格式。"
  );
  process.exit(1);
}

writeFileSync(targetFile, nextSource, "utf8");

if (nextEnvId) {
  console.log(`已切到云托管模式：cloudEnvId = ${nextEnvId}`);
  if (currentLocalUrl && !options.keepLan) {
    console.log(
      `  已顺手清掉 localApiBaseUrl（原来是 ${currentLocalUrl}），避免内网地址进包。`
    );
    console.log("  之后要切回局域网调试，重新运行 npm run miniapp:lan 即可。");
  }
  console.log("");
  console.log("接下来：");
  console.log("  1. 在云托管控制台确认服务名是 guixun-api（与小程序里的常量一致）");
  console.log("  2. 给服务开启「内网访问」——callContainer 只能走内网");
  console.log("  3. 在微信开发者工具里重新编译，然后随便点一下列表页");
  console.log("  4. 若仍报错，看报错是否变成「服务不存在」：那说明服务名或环境 ID 不对");
} else {
  console.log("已切回域名 / 局域网 HTTP 模式（cloudEnvId 清空）。");
  console.log(
    `  当前 localApiBaseUrl = ${nextLocalUrl || "（空）"}，预览版会受合法域名限制。`
  );
  console.log("  要真机连本机，运行 npm run miniapp:lan 写入局域网地址。");
}
