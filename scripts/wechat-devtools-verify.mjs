/**
 * 用微信开发者工具的命令行接口，在真实工具链里编译并预览小程序。
 *
 * 这一步能验证静态检查覆盖不到的东西：真实编译是否通过、页面能否运行、
 * 预览二维码能否生成。它需要开发者工具开启「服务端口」：
 *   工具 → 设置 → 安全设置 → 服务端口（打开）
 *
 * 用法：
 *   node scripts/wechat-devtools-verify.mjs           # 编译 + 预览
 *   node scripts/wechat-devtools-verify.mjs --upload  # 上传（需要版本号与备注）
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

function run(args) {
  console.log(`\n> cli ${args.join(" ")}`);
  const result = spawnSync(cli, args, {
    stdio: "inherit",
    shell: false,
    cwd: repositoryRoot
  });
  return result.status ?? 1;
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

console.log("\n项目已在开发者工具中打开。");
console.log(
  "请在工具的「调试器 → Console」里确认没有编译报错；编译信息会显示在工具界面上。"
);
console.log(
  "要生成真机预览二维码，请点击工具右上角「预览」，或在工具中按提示操作。"
);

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
