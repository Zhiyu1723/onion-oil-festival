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
function runCli(cli, args, options = {}) {
  const shim = path.join(
    os.tmpdir(),
    `wx-devtools-${process.pid}-${Math.random().toString(36).slice(2)}.cmd`
  );

  // `call` 让批处理在 cli.bat 结束后把控制权交回来，
  // 否则 cli.bat 里的 `exit` 会直接结束整个 cmd，我们拿不到退出码。
  const line = ["@echo off", "chcp 65001 >nul", `call "${cli}" ${args.map(quoteForCmd).join(" ")}`]
    .join("\r\n");

  writeFileSync(shim, `${line}\r\n`, "utf8");
  try {
    return execFileSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", shim], {
      windowsHide: true,
      ...options
    });
  } finally {
    rmSync(shim, { force: true });
  }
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
  let output = "";
  try {
    output = runCli(cli, ["islogin"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch (error) {
    // cli.bat 会把告警写到 stderr，但退出码仍可能是 0；
    // 因此以能否解析出 login 字段为准，而不是以退出码为准。
    output = `${error.stdout ?? ""}${error.stderr ?? ""}`;
  }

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
 * 读出 config.local.ts 里的云托管环境 ID。
 *
 * 空字符串表示走局域网 HTTP，非空表示走 `wx.cloud.callContainer`。
 * 这两种模式的部署前提完全不同，上传后续提示必须分开说。
 */
function readCloudEnvId() {
  const localConfigPath = path.join(
    projectRoot,
    "miniprogram",
    "config.local.ts"
  );
  if (!existsSync(localConfigPath)) {
    return "";
  }
  const content = readFileSync(localConfigPath, "utf8");
  return (
    /export\s+const\s+cloudEnvId\s*=\s*["']([^"']*)["']/.exec(content)?.[1] ?? ""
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
  const localConfigPath = path.join(
    projectRoot,
    "miniprogram",
    "config.local.ts"
  );
  if (!existsSync(localConfigPath)) {
    return;
  }
  const content = readFileSync(localConfigPath, "utf8");
  const cloudValue =
    /export\s+const\s+cloudEnvId\s*=\s*["']([^"']*)["']/.exec(content)?.[1] ?? "";
  const localValue =
    /export\s+const\s+localApiBaseUrl\s*=\s*["']([^"']*)["']/.exec(content)?.[1] ??
    "";

  const freshness = describeAddressFreshness({
    // 云托管模式下真正生效的是环境 ID，不是这个地址；此时不需要比对。
    apiBaseUrl: localValue,
    usesCloudContainer: Boolean(cloudValue.trim())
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

  const projectConfig = JSON.parse(
    readFileSync(path.join(projectRoot, "project.config.json"), "utf8")
  );
  console.log(
    `③ 上传：appid=${projectConfig.appid} 版本=${version}\n   描述=${desc}`
  );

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

  try {
    runCli(cli, args, { stdio: "inherit" });
  } catch (error) {
    console.error(`\n上传失败：${error.message}`);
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
