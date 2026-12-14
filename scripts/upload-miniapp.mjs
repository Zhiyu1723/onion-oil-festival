#!/usr/bin/env node
/**
 * 上传小程序的**开发版**到微信公众平台。
 *
 * 为什么需要这个脚本，而不是直接敲 CLI：
 *
 * 1. CLI 路径在不同机器上不一样，且必须是 `cli.bat`（直接调 `cli` 会走错分支）；
 * 2. 上传前必须确认「已登录」，否则 CLI 会弹出二维码并一直等待，看起来像卡死；
 * 3. 上传前必须跑一次校验——带着占位域名或本机地址上传，事后很难发现；
 * 4. 版本号与描述应当可追溯（谁、什么时候、什么代码状态）。
 *
 * 用法：
 *   node scripts/upload-miniapp.mjs                        # 自动生成版本号与描述
 *   node scripts/upload-miniapp.mjs --desc "修了登录门禁"
 *   node scripts/upload-miniapp.mjs --version 0.2.0
 *
 * 注意：开发版不要求 HTTPS，也不需要在小程序后台配置合法域名，
 * 因此可以带着局域网地址上传，用于同一 WiFi 下的真机联调。
 * 体验版/正式版会强制 HTTPS 并且要求域名已备案且已配置，不能这样上传。
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describeAddressFreshness } from "./lib/lan-address.mjs";

const projectRoot = path.resolve("apps/miniapp");
const cliCandidates = [
  "C:\\Program Files (x86)\\Tencent\\微信web开发者工具\\cli.bat",
  "C:\\Program Files\\Tencent\\微信web开发者工具\\cli.bat",
  path.join(
    process.env.LOCALAPPDATA ?? "",
    "Programs",
    "微信开发者工具",
    "cli.bat"
  )
];

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) {
    return "";
  }
  return (process.argv[index + 1] ?? "").trim();
}

/** 版本号默认取时间戳，保证每次上传都不会因为版本号重复而被拒。 */
function defaultVersion() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate())
  ].join(".") + `.${pad(now.getHours())}${pad(now.getMinutes())}`;
}

/**
 * 描述里带上 git 短哈希。
 *
 * 上传后平台只留一行描述，过几天回头看「这一版到底是什么代码」
 * 就只能靠它。拿不到 git 时降级为不带哈希，不因此中断上传。
 */
function defaultDescription() {
  const stamp = new Date().toLocaleString("zh-CN", { hour12: false });
  try {
    const hash = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: path.resolve(projectRoot, "..", ".."),
      encoding: "utf8"
    }).trim();
    return `开发版 ${stamp} @${hash}`;
  } catch {
    return `开发版 ${stamp}`;
  }
}

/**
 * 经一个临时 `.cmd` 包装调用 CLI。
 *
 * 为什么绕这一圈：
 *
 * 1. Windows 上不能直接 spawn `.bat`——它不是可执行文件，Node 抛
 *    `spawnSync ... EINVAL`。手工在 PowerShell/CMD 里敲能成，是因为
 *    那两个 shell 自己会转交给 cmd.exe，换成 Node 就没有这层了。
 * 2. 而 `cmd.exe /d /s /c <cli> args...` 这条路也不通：
 *    CLI 路径是 `C:\Program Files (x86)\...`，带空格，
 *    cmd 会把它当成 `'C:\Program' is not recognized`。
 * 3. 靠拼引号又太脆：路径含中文、项目路径含中文、
 *    上传描述是我们自己写的自由文本，三者叠加迟早出错。
 *
 * 把命令写进一个临时 `.cmd`、再执行整个文件，引号就只由 cmd 自己解析一次，
 * 我们的参数完全不经过 cmd 的命令行拆分。这也顺带让参数里的中文
 * 走 `chcp 65001` 指定的编码，不受当前代码页影响。
 */
/**
 * 经一个临时 `.cmd` 包装调用 CLI，**并捕获它的输出**。
 *
 * ## 为什么必须捕获输出，而不能只看退出码
 *
 * 实测过：CLI 上传**失败**时退出码仍然是 **0**。
 *
 *     $ node probe.mjs
 *     exit: 0（无异常）
 *     含 invalid appid: true
 *
 * 所以「进程没抛异常」完全不等于「上传成功」。早先这里用
 * `stdio: "inherit"` 且不看输出，结果是 CLI 明确报了
 * `AppID 不合法, invalid appid (code 10)`，脚本照样打印
 * 「✓ 上传完成」—— 这是最坏的一类 bug：**把失败报成成功**，
 * 让人以为传上去了、跑去真机测一个根本没更新的版本。
 *
 * 现在把 stdout/stderr 都捕获下来（在 `.cmd` 里用 `2>&1` 合并成一股），
 * 既打印给人看，也按已知的失败特征判断成败。
 */
function runCli(cli, args, options = {}) {
  const shim = path.join(
    os.tmpdir(),
    `wx-devtools-${process.pid}-${Math.random().toString(36).slice(2)}.cmd`
  );

  // `call` 让批处理在 cli.bat 结束后把控制权交回来，
  // 否则 cli.bat 里的 `exit` 会直接结束整个 cmd，我们拿不到退出码。
  // `2>&1`：把 stderr 并进 stdout，好让下面用同一份文本判断成败。
  const line = [
    "@echo off",
    "chcp 65001 >nul",
    `call "${cli}" ${args.map(quoteForCmd).join(" ")} 2>&1`
  ].join("\r\n");

  writeFileSync(shim, `${line}\r\n`, "utf8");
  try {
    const raw = execFileSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", shim], {
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      ...options
    });
    const text = String(raw ?? "");
    console.log(text.trimEnd());
    return { ok: !looksLikeCliFailure(text), text };
  } catch (error) {
    // 退出码非 0：我们自己抛出来，连同已捕获的输出。
    const text = `${error.stdout ?? ""}${error.stderr ?? ""}`;
    console.log(String(text).trimEnd());
    return { ok: false, text: String(text) };
  } finally {
    rmSync(shim, { force: true });
  }
}

/**
 * 判断 CLI 输出是否代表失败。
 *
 * 因为退出码恒为 0（见上），只能按文案。这里只列**确凿**的失败特征，
 * 刻意保守：宁可漏判也不误判 —— 把成功报成失败会让人去重试一个已经成功的上传，
 * 而重试会因为版本号重复被平台拒，反而更难查。
 *
 * 刻意**不**用宽泛的 `/Error:/`：开发者工具正常输出里就可能夹带
 * `DeprecationWarning` 之类的字样，那会天天误报。
 */
function looksLikeCliFailure(text) {
  return [
    /invalid appid/i,
    /\bcode 10\b/i,
    /错误码\s*10\b/,
    /上传失败/,
    /upload fail/i,
    /编译错误/
  ].some((pattern) => pattern.test(text));
}

/**
 * 供 cmd 使用的引号处理。
 *
 * cmd 不接受转义内层引号，因此含 `"` 的取值直接拒绝——
 * 上传描述是我们自己传的，与其生成一条语义被改写的命令，不如直接报错。
 */
function quoteForCmd(value) {
  const text = String(value);
  if (text.includes('"')) {
    throw new Error(`参数不能包含双引号：${text}`);
  }
  return `"${text}"`;
}

function findCli() {
  for (const candidate of cliCandidates) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }
  console.error(
    "未找到微信开发者工具的 cli.bat。请在「微信开发者工具 → 设置 → 安全设置」中\n" +
      "开启服务端口，并确认安装路径在这几处之一：\n" +
      cliCandidates.map((c) => `  ${c}`).join("\n")
  );
  process.exit(1);
}

/** 读 `project.config.json` 里当前的 appid（正常情况下是占位值）。 */
function readAppId(configPath) {
  const text = readFileSync(configPath, "utf8");
  return /"appid"\s*:\s*"([^"]*)"/.exec(text)?.[1] ?? "";
}

/**
 * 把真实 AppID 临时写进 `project.config.json`。
 *
 * 用**按行替换**而不是 `JSON.parse` + `JSON.stringify`：后者会把整个文件重排，
 * 一旦还原时出岔子，diff 里就是一大片无关改动，真正改了什么反而看不见。
 * 只动 appid 那一行，还原就是逐字节的还原。
 *
 * 找不到 appid 字段时**直接失败**。静默跳过会让 CLI 拿着占位值去上传，
 * 报一个与真实原因无关的错误 —— 那正是这次踩过的坑。
 */
function injectAppId(configPath, appId) {
  const text = readFileSync(configPath, "utf8");
  const pattern = /("appid"\s*:\s*")[^"]*(")/;
  if (!pattern.test(text)) {
    throw new Error(
      `project.config.json 里找不到 appid 字段，无法注入真实 AppID：${configPath}`
    );
  }
  writeFileSync(configPath, text.replace(pattern, `$1${appId}$2`), "utf8");
}

/**
 * 从仓库根目录的 `.env` 读真实 AppID。
 *
 * 只做行解析，不引入依赖 —— 与 `scripts/serve.mjs` 里读 `.env` 的做法一致。
 * 顺带脱掉成对引号：写 `.env` 时带引号很常见，而值本身不该带引号。
 */
function readEnvAppId() {
  const envPath = path.resolve(".env");
  if (!existsSync(envPath)) {
    return "";
  }
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = /^\s*WX_APPID\s*=\s*(.*)$/.exec(line);
    if (match) {
      const value = match[1].trim().replace(/^(['"])(.*)\1$/, "$2").trim();
      // 与小程序 AppID 的形状对齐：wx + 16 位十六进制。写错成别的值时提前发现，
      // 而不是等 CLI 回一句 invalid appid。
      if (value && !/^wx[0-9a-f]{16}$/i.test(value)) {
        console.error(
          `\n.env 里的 WX_APPID 形状不对（应为 wx + 16 位十六进制，共 18 个字符）。\n` +
            `  当前值长度为 ${value.length}，未按预期匹配。请核对后重试。`
        );
        process.exit(1);
      }
      return value;
    }
  }
  return "";
}

/** 日志里只露前 6 位与后 4 位，够定位是哪个小程序，又不至于把完整标识抄走。 */
function maskAppId(appId) {
  if (appId.length <= 10) {
    return appId;
  }
  return `${appId.slice(0, 6)}…${appId.slice(-4)}`;
}

/**
 * 我们不在这里跑校验，而是复用 `validate-miniapp.mjs`。
 *
 * 理由是「哪些项能带着上传」这个判断只能有一处，复制一份出来迟早会走样。
 *
 * `--ack-manual` 透传下去：那类「只能在微信后台人工核对」的前提（如基础库
 * 最低版本）脚本永远验证不了，没有出口的话 `--release` 会永久阻塞上传，
 * 人被逼着绕过整个校验脚本——那才是真正危险的做法。
 */
function runValidation() {
  console.log("① 上传前校验（按「仅开发版」放行本机地址与占位域名）…");
  const args = [path.resolve("scripts", "validate-miniapp.mjs"), "--release", "--develop-upload"];
  if (process.argv.includes("--ack-manual")) {
    args.push("--ack-manual");
    console.log("   （已带 --ack-manual：后端人工核对项不算阻塞，但仍会打印）");
  }
  try {
    execFileSync(process.execPath, args, { stdio: "inherit" });
  } catch {
    console.error(
      "\n校验未通过，已中止上传。\n" +
        "请先处理上面的失败项（结构性问题不能带着上传）。\n" +
        "若失败项只有「基础库最低版本设置」这类脚本查不到的项，去后台确认后\n" +
        "加 --ack-manual 重新上传。"
    );
    process.exit(1);
  }
}

function ensureLoggedIn(cli) {
  console.log("② 检查开发者工具登录状态…");
  /*
   * 以能否解析出 login 字段为准，而不是以退出码或 lookLikeCliFailure 为准：
   * `islogin` 的输出里本来就带 `Error` 之类的字样时会被误判，
   * 而这里要的事实只有一个 —— 登录与否。
   */
  const output = runCli(cli, ["islogin"]).text;

  const match = /\{\s*"login"\s*:\s*(true|false)\s*\}/.exec(output);
  if (!match) {
    console.error(
      "无法解析登录状态，原始输出：\n" +
        output
          .split(/\r?\n/)
          .filter((line) => line.trim() && !/DeprecationWarning|trace-deprecation/.test(line))
          .join("\n")
    );
    process.exit(1);
  }
  if (match[1] !== "true") {
    console.error(
      "微信开发者工具尚未登录。请先打开开发者工具并用有该小程序权限的微信号扫码登录，\n" +
        "然后再运行本脚本（登录态由开发者工具维护，脚本无法代你登录）。"
    );
    process.exit(1);
  }
  console.log("   ✓ 已登录");
}

/**
 * 读 `config.local.ts` 的原文；不存在时返回 `null`。
 *
 * 这个文件由 `npm run miniapp:lan` 生成，开发机上可能还没生成过，
 * 所以「不存在」是正常情况，调用方各自决定怎么处理。
 */
function readLocalConfig() {
  const localConfigPath = path.join(
    projectRoot,
    "miniprogram",
    "config.local.ts"
  );
  if (!existsSync(localConfigPath)) {
    return null;
  }
  return readFileSync(localConfigPath, "utf8");
}

/**
 * 读出 config.local.ts 里的云托管环境 ID。
 *
 * 空字符串表示走局域网 HTTP，非空表示走 `wx.cloud.callContainer`。
 * 这两种模式的部署前提完全不同，上传后续提示必须分开说。
 */
function readCloudEnvId() {
  return (
    /export\s+const\s+cloudEnvId\s*=\s*["']([^"']*)["']/.exec(
      readLocalConfig() ?? ""
    )?.[1] ?? ""
  );
}

/**
 * 上传前确认「包里的 API 地址」还是本机当前地址。
 *
 * 域名模式下这个地址是电脑的局域网 IP，由 DHCP 分配，换 WiFi 后会变。
 * 地址过期时上传出来的版本连不上 API，而报错信息指向的是域名或网络，
 * 跟「IP 变了」毫无关系，很难查到。所以宁可在这里提前说清楚。
 *
 * 只警告不中止：地址过期仍可能是有意为之（比如给别的网段打包）。
 */
function warnStaleApiAddress() {
  const content = readLocalConfig();
  if (content === null) {
    return;
  }
  const localValue =
    /export\s+const\s+localApiBaseUrl\s*=\s*["']([^"']*)["']/.exec(content)?.[1] ??
    "";

  const freshness = describeAddressFreshness({
    // 云托管模式下真正生效的是环境 ID，不是这个地址；此时不需要比对。
    apiBaseUrl: localValue,
    usesCloudContainer: Boolean(readCloudEnvId().trim())
  });
  if (freshness) {
    console.log(`  ${freshness}\n`);
  }
}

function main() {
  const cli = findCli();
  const version = readArg("version") || defaultVersion();
  const desc = readArg("desc") || defaultDescription();

  runValidation();
  warnStaleApiAddress();
  ensureLoggedIn(cli);

  const projectConfigPath = path.join(projectRoot, "project.config.json");
  const placeholderAppId = readAppId(projectConfigPath);

  /*
   * 仓库里 `project.config.json` 的 appid 是**占位值**（`wx0000000000000000`），
   * 真实 AppID 放在 gitignore 的 `.env` 的 `WX_APPID` 里。
   *
   * 为什么不能直接把真值写在 project.config.json：AppID 是绑账号的标识，
   * 一旦进了公开仓库或交付包就必须逐个清（这个来回折腾过一次）。
   *
   * 所以上传时**临时注入**、结束再**原样还原**。还原放在 finally 里：
   * 上传失败、CLI 崩溃、甚至我们抛异常，都不能把真实 AppID 留在仓库里 ——
   * 那种"临时改一下，忘了改回来"的泄漏正是这条规则最容易被绕过的时刻。
   */
  const realAppId = readEnvAppId();
  if (!realAppId) {
    console.error(
      "\n未在 .env 里找到 WX_APPID，无法上传。\n" +
        "  project.config.json 是不带真实 AppID 的（占位值 " +
        placeholderAppId +
        "），上传时由脚本临时注入。\n" +
        "  请在仓库根目录的 .env 里加一行：WX_APPID=<你的小程序 AppID>\n" +
        "  （.env 已被 .gitignore 排除，不会进仓库或交付包。）"
    );
    process.exit(1);
  }

  console.log(`③ 上传：appid=${maskAppId(realAppId)} 版本=${version}\n   描述=${desc}`);

  const original = readFileSync(projectConfigPath, "utf8");
  let restored = false;
  const restore = () => {
    if (!restored) {
      writeFileSync(projectConfigPath, original, "utf8");
      restored = true;
    }
  };
  /*
   * 兜底：`process.exit()` **不会**执行 `finally`。
   *
   * 这不是理论 —— 实测踩到了：`try` 里调了一次 `process.exit(1)`（上传失败分支），
   * 进程当场终止，`finally` 里的还原压根没跑到，**真实 AppID 就这样留在了仓库里**，
   * `git status` 立刻显示 project.config.json 被改。
   *
   * `process.on("exit")` 在 `process.exit()` 时**仍会**同步执行，
   * 所以这里再挂一道。还原本身是同步的 `writeFileSync`，在 exit 处理器里可以安全调用。
   *
   * 换句话说，下面还有两个规矩：
   *   1. `try` 块内**绝不**调用 `process.exit`，只设标志、退出 try 后再退出进程；
   *   2. 即便如此也留着这道兜底 —— 「临时改一下、忘了改回来」正是这类规则
   *      最容易被绕过的时刻，而它泄漏的是真实标识。
   */
  process.on("exit", restore);

  let uploadFailed = false;
  try {
    injectAppId(projectConfigPath, realAppId);

    // 参数名以 `cli upload --help` 为准：`--project` / `--version` / `--desc`。
    // （不是 `--upload-version`，那个写法会让 CLI 报 Missing required arguments。）
    const args = [
      "upload",
      "--project",
      projectRoot,
      "--version",
      version,
      "--desc",
      desc
    ];

    const result = runCli(cli, args);
    if (!result.ok) {
      console.error(
        `\n上传失败（CLI 报告的失败，见上面输出）。\n` +
          `  常见原因：AppID 不合法（占位值没被替换掉）、开发者工具未登录该小程序、\n` +
          `  或该微信号没有这个小程序的开发权限。`
      );
      uploadFailed = true;
    }
  } finally {
    restore();
  }

  // 还原之后再退出进程：见上面关于 process.exit 与 finally 的说明。
  if (uploadFailed) {
    process.exit(1);
  }

  /*
   * 后续提示必须按模式分开说。
   *
   * 之前这里写死「用户需与 API 在同一局域网」—— 那是域名模式的前提。
   * 云托管模式下走的是 `wx.cloud.callContainer`，由微信内网回源，
   * 手机用什么网络都行。照着错的那句去排查，会白折腾半天。
   */
  const usesCloud = Boolean(readCloudEnvId().trim());
  const nextSteps = usesCloud
    ? `  提醒：这是**开发版**，走云托管（wx.cloud.callContainer），不要求手机与电脑同网。\n` +
      `  前提是云托管服务已部署、数据库可连；这两件在别处，包里看不出来。`
    : `  提醒：这是**开发版**。项目成员可扫码体验，但用户需与 API 在同一局域网。`;

  console.log(
    `\n✓ 上传完成。\n` +
      `  去 微信公众平台 → 管理 → 版本管理 查看（微信开发者工具 → 上传 也能看到）。\n` +
      nextSteps
  );
}

main();
