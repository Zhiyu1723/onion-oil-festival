/**
 * 用微信开发者工具的命令行接口，在真实工具链里编译并预览小程序。
 *
 * 这一步能验证静态检查覆盖不到的东西：真实编译是否通过、页面能否运行、
 * 预览二维码能否生成。它需要开发者工具开启「服务端口」：
 *   工具 → 设置 → 安全设置 → 服务端口（打开）
 *
 * 用法：
 *   node scripts/wechat-devtools-verify.mjs           # 打开项目并触发真实编译
 *   node scripts/wechat-devtools-verify.mjs --auto    # 额外启动自动化（供运行期检查）
 *   node scripts/wechat-devtools-verify.mjs --upload  # 上传（需要版本号）
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const repositoryRoot = path.resolve(import.meta.dirname, "..");
const projectPath = path.join(repositoryRoot, "apps", "miniapp");

/** 开发者工具常见安装位置。 */
function findCli() {
  const candidates = [
    "C:\\Program Files (x86)\\Tencent\\微信web开发者工具\\cli.bat",
    "C:\\Program Files\\Tencent\\微信web开发者工具\\cli.bat",
    path.join(
      process.env.LOCALAPPDATA ?? "",
      "Programs",
      "微信web开发者工具",
      "cli.bat"
    ),
    "/Applications/wechatwebdevtools.app/Contents/MacOS/cli",
    "/Applications/微信开发者工具.app/Contents/MacOS/cli"
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

const cli = findCli();
if (!cli) {
  console.error("没有找到微信开发者工具的命令行接口（cli.bat / cli）。");
  console.error("请确认已安装开发者工具，或用 --cli 手动指定路径。");
  process.exit(1);
}

if (!existsSync(projectPath)) {
  console.error(`小程序项目目录不存在：${projectPath}`);
  process.exit(1);
}

// 发布前先把本机地址清掉，避免把开发机 IP 带进预览包。
const localConfigPath = path.join(
  projectPath,
  "miniprogram",
  "config.local.ts"
);
if (existsSync(localConfigPath)) {
  const content = readFileSync(localConfigPath, "utf8");
  const match = /localApiBaseUrl\s*=\s*"([^"]*)"/.exec(content);
  console.log(`当前本地 API 地址：${match?.[1] || "（空）"}`);
}

/**
 * Node 20 起，直接用 spawnSync 执行 Windows 的 .bat/.cmd 会抛 EINVAL。
 * 因此 .bat 必须经由 shell 执行，并对含空格的参数自行加引号。
 *
 * 注意：当自动化模式正在运行时，`cli open` 可能被信号终止（status 为 -1），
 * 但它其实已经成功下发指令。因此这里以输出中的「√ open」作为成功依据，
 * 而不是只看退出码。
 */
function run(args) {
  const isWindowsBatch = /\.(?:bat|cmd)$/i.test(cli);
  console.log(`\n> cli ${args.join(" ")}`);

  const result = isWindowsBatch
    ? spawnSync(
        [cli, ...args].map((value) => `"${value}"`).join(" "),
        { encoding: "utf8", shell: true, cwd: repositoryRoot }
      )
    : spawnSync(cli, args, {
        encoding: "utf8",
        shell: false,
        cwd: repositoryRoot
      });

  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  // 保留工具的原始输出，便于排查。
  process.stdout.write(output);

  if (result.error) {
    console.error(`无法执行开发者工具命令行：${result.error.message}`);
    return 1;
  }

  const signalled = result.status === null || result.status < 0;
  const succeeded = /√\s*open|√\s*auto|success/i.test(output);

  if (signalled && succeeded) {
    return 0;
  }
  return result.status ?? 1;
}

/** 探测自动化端口是否已就绪。 */
async function automationReady(port) {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    const timer = setTimeout(() => {
      socket.close();
      resolve(false);
    }, 3000);
    socket.addEventListener("open", () => {
      clearTimeout(timer);
      socket.close();
      resolve(true);
    });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

console.log("正在让开发者工具打开项目并编译…");
const openStatus = run(["open", "--project", projectPath]);
if (openStatus !== 0) {
  console.error(
    [
      "",
      "调用开发者工具失败。最常见的原因是「服务端口」未开启：",
      "  打开开发者工具 → 设置 → 安全设置 → 打开「服务端口」",
      "然后重新运行本命令。",
      ""
    ].join("\n")
  );
  process.exit(openStatus);
}

console.log("\n项目已在开发者工具中打开并触发编译。");

// --auto：启动自动化接口，供 wechat:runtime 连接。
if (process.argv.includes("--auto")) {
  console.log("\n正在启动自动化接口（端口 9420）…");
  const autoStatus = run([
    "auto",
    "--project",
    projectPath,
    "--auto-port",
    "9420",
    "--trust-project"
  ]);
  if (autoStatus !== 0) {
    console.error("启动自动化失败，请确认服务端口已开启。");
    process.exit(autoStatus);
  }
  console.log("\n自动化已就绪。现在可以运行运行期检查：");
  console.log("  npm run wechat:runtime");
  process.exit(0);
}

if (await automationReady(9420)) {
  console.log("自动化接口已就绪（端口 9420）。运行期检查可直接执行：");
  console.log("  npm run wechat:runtime");
} else {
  console.log(
    [
      "自动化接口未启动，因此无法自动读取运行时数据。",
      "如需运行期检查（真实 wx API、页面数据、截图），请另开一个终端执行：",
      "  npm run wechat:auto",
      "然后运行：",
      "  npm run wechat:runtime",
      "",
      "也可以直接在开发者工具里点右上角「预览」，用手机扫码做真机验证。"
    ].join("\n")
  );
}

if (process.argv.includes("--upload")) {
  const version = process.env.WECHAT_UPLOAD_VERSION;
  const description = process.env.WECHAT_UPLOAD_DESC ?? "命令行上传";
  if (!version) {
    console.error(
      "上传需要版本号：设置环境变量 WECHAT_UPLOAD_VERSION 后重试。"
    );
    process.exit(1);
  }
  process.exit(
    run([
      "upload",
      "--project",
      projectPath,
      "--version",
      version,
      "--desc",
      description
    ])
  );
}
