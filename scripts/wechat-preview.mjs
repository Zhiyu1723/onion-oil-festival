/**
 * 生成真机预览二维码。
 *
 * 群里/口头的「扫码预览」很容易卡在两个地方，这个脚本把它们提前说清楚：
 *   1. `cli preview` 必须用**绝对路径**，否则会报
 *      「请检查 project.config.json 是否存在及是否有效」而 AppID 也是 undefined。
 *   2. 预览包在手机上要不要走「合法域名」校验，取决于微信的策略，
 *      而在电脑上无法提前判定。如果手机上出现
 *      「不在以下 request 合法域名列表中」，那就是预览包强制校验了域名，
 *      局域网 HTTP 地址用不了——此时需要 HTTPS 隧道或备案域名。
 *
 * 因此脚本在生成二维码之前，先把当前将被打进包里的 API 地址打印出来，
 * 并明确告知它是否属于「预览/体验版可能用不了」的那一类。
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describeAddressFreshness } from "./lib/lan-address.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, "..");
const projectPath = path.join(repositoryRoot, "apps", "miniapp");

const CLI_CANDIDATES = [
  "C:\\Program Files (x86)\\Tencent\\微信web开发者工具\\cli.bat",
  "C:\\Program Files\\Tencent\\微信web开发者工具\\cli.bat"
];

function findCli() {
  for (const candidate of CLI_CANDIDATES) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** 读取当前配置：与小程序运行时保持同一优先级（config.local.ts 优先）。 */
function configuredApiBaseUrl() {
  const localConfig = path.join(
    projectPath,
    "miniprogram",
    "config.local.ts"
  );
  if (existsSync(localConfig)) {
    const content = readFileSync(localConfig, "utf8");
    const match = /export\s+const\s+localApiBaseUrl\s*=\s*["']([^"']*)["']/.exec(
      content
    );
    const value = match?.[1]?.trim();
    if (value) {
      return { url: value, source: "config.local.ts" };
    }
  }

  const config = readFileSync(
    path.join(projectPath, "miniprogram", "config.ts"),
    "utf8"
  );
  const develop = /develop:\s*"([^"]*)"/.exec(config);
  return { url: develop?.[1] ?? "(未配置)", source: "config.ts 的 develop" };
}

if (!existsSync(projectPath)) {
  console.error(`小程序项目目录不存在：${projectPath}`);
  process.exit(1);
}

const cli = findCli();
if (!cli) {
  console.error("没有找到微信开发者工具的 cli.bat，请确认已安装开发者工具。");
  process.exit(1);
}

const { url, source } = configuredApiBaseUrl();
console.log(`即将打进预览包的 API 地址：${url}`);
console.log(`  来源：${source}`);

// 地址新鲜度：域名模式下 API 地址是电脑的局域网 IP，而它是 DHCP 分配的，
// 换 WiFi 后会变。地址过期时预览包连不上，但报错信息不会提到「IP 变了」，
// 所以在上传前就比对一次。
{
  const localConfigPath = path.join(
    projectPath,
    "miniprogram",
    "config.local.ts"
  );
  const localConfig = existsSync(localConfigPath)
    ? readFileSync(localConfigPath, "utf8")
    : "";
  const cloudValue =
    /export\s+const\s+cloudEnvId\s*=\s*["']([^"']*)["']/.exec(localConfig)?.[1] ??
    "";
  const freshness = describeAddressFreshness({
    apiBaseUrl: url,
    usesCloudContainer: Boolean(cloudValue.trim())
  });
  if (freshness) {
    console.log(`  ${freshness}`);
  }
}

if (/^http:\/\//i.test(url)) {
  console.log("");
  console.log("  注意：这是明文 HTTP 地址。");
  console.log("  - 开发者工具里可以正常访问（project.config.json 已设 urlCheck: false）");
  console.log("  - 但手机上的预览包是否同样放行，只能扫码后才知道");
  console.log("  - 若手机报「不在以下 request 合法域名列表中」，说明预览包强制校验域名，");
  console.log("    需要改用 HTTPS 隧道或已备案的 HTTPS 域名");
}

console.log("");
console.log("> cli preview（正在生成二维码）");
console.log("");

// 注意：必须传绝对路径。相对路径会让 cli 找不到 project.config.json，
// 报「请检查 project.config.json 是否存在及是否有效」，且 AppID 显示为 undefined。
//
// 另外 cli.bat 位于 "C:\Program Files (x86)\..."，路径含空格：
// 走 shell 时必须给可执行文件本身也加引号，否则会报
// 「'C:\Program' is not recognized as an internal or external command」。
const isWindowsBatch = /\.(?:bat|cmd)$/i.test(cli);

/*
 * 二维码落盘。
 *
 * cli 默认只把二维码画在终端里（一堆半角方块），没法存进交付物、也没法
 * 发给别人扫。`--qr-output` 可以让它同时写一份图片。
 *
 * 默认写到仓库根的 `preview-qr.jpg` —— 它已经在 `.gitignore` 里
 * （含体验版入口且每次运行都不同，本来就不该入库），所以不需要额外约定。
 * 也可以用 `--qr-output <路径>` 指到别处。
 */
const qrOutputFlag = process.argv.indexOf("--qr-output");
const qrOutput =
  qrOutputFlag >= 0 && process.argv[qrOutputFlag + 1]
    ? path.resolve(process.argv[qrOutputFlag + 1])
    : path.join(repositoryRoot, "preview-qr.jpg");

const previewArgs = ["preview", "--project", projectPath, "--qr-format", "image", "--qr-output", qrOutput];

const result = isWindowsBatch
  ? spawnSync(
      [cli, ...previewArgs].map((argument) => `"${argument}"`).join(" "),
      { shell: true, stdio: "inherit", cwd: repositoryRoot }
    )
  : spawnSync(cli, previewArgs, {
      shell: false,
      stdio: "inherit",
      cwd: repositoryRoot
    });

// cli 在成功时也可能返回非零码（自动化模式下指令已下发），因此不只看退出码。
if (existsSync(qrOutput)) {
  const { size } = statSync(qrOutput);
  console.log(`\n  二维码已写入：${path.relative(repositoryRoot, qrOutput)}（${Math.round(size / 1024)} KB）`);
} else {
  console.log(
    `\n  ★ 二维码没有落盘到 ${path.relative(repositoryRoot, qrOutput)}。` +
      "上面终端里的方块图仍然可以扫描；若要用图片，请确认 cli 版本支持 --qr-output。"
  );
}
process.exit(result.status ?? 0);
