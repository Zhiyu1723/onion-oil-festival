#!/usr/bin/env node
/**
 * 真机调试辅助脚本：探测本机局域网 IP，写入小程序的本地 API 地址，
 * 并验证 API 是否已经在监听、手机是否可能连得上。
 *
 * 用法：
 *   node scripts/miniapp-lan.mjs                 # 探测并写入
 *   node scripts/miniapp-lan.mjs --ip 10.0.0.5   # 手动指定地址
 *   node scripts/miniapp-lan.mjs --port 3001     # 指定端口
 *   node scripts/miniapp-lan.mjs --check         # 只做连通性检查，不写文件
 *   node scripts/miniapp-lan.mjs --clear         # 清空本地地址，回到默认值
 */
import { networkInterfaces } from "node:os";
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

function parseArguments(argv) {
  const options = { ip: "", port: 3001, check: false, clear: false };
  for (let index = 0; index < argv.length; index += 1) {
    const current = argv[index];
    if (current === "--ip") {
      options.ip = argv[index + 1] ?? "";
      index += 1;
    } else if (current === "--port") {
      options.port = Number(argv[index + 1] ?? 3001);
      index += 1;
    } else if (current === "--check") {
      options.check = true;
    } else if (current === "--clear") {
      options.clear = true;
    }
  }
  return options;
}

/**
 * 给每张网卡打分，优先选择最可能是「手机也能访问到」的那个地址。
 * 虚拟网卡（VMware / VirtualBox / WSL / Docker）会被降权。
 */
function scoreAddress(address, name) {
  const lowered = name.toLowerCase();
  const virtualHints = [
    "vmware",
    "virtualbox",
    "vethernet",
    "wsl",
    "docker",
    "loopback",
    "tailscale",
    "zerotier",
    "hyper-v",
    "蓝牙",
    "bluetooth"
  ];
  let score = 0;

  if (/^192\.168\./.test(address)) {
    score += 40;
  } else if (/^10\./.test(address)) {
    score += 30;
  } else if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) {
    score += 30;
  } else {
    // 公网地址也能用，但校园网里更常见的是私有地址。
    score += 10;
  }

  if (/^(wl|wi-?fi|wlan)/i.test(lowered)) {
    score += 25;
  }
  if (/^(en|eth)/i.test(lowered)) {
    score += 20;
  }
  if (virtualHints.some((hint) => lowered.includes(hint))) {
    score -= 60;
  }

  return score;
}

function detectLanAddresses() {
  const candidates = [];
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    for (const entry of addresses ?? []) {
      const family = typeof entry.family === "string" ? entry.family : "";
      if (family !== "IPv4" || entry.internal) {
        continue;
      }
      if (/^(127\.|169\.254\.)/.test(entry.address)) {
        continue;
      }
      candidates.push({
        address: entry.address,
        name,
        score: scoreAddress(entry.address, name)
      });
    }
  }
  return candidates.sort((left, right) => right.score - left.score);
}

function writeLocalConfig(apiBaseUrl) {
  const body = apiBaseUrl
    ? `export const localApiBaseUrl = "${apiBaseUrl}";\n`
    : `export const localApiBaseUrl = "";\n`;

  writeFileSync(
    targetFile,
    `// 本文件由 \`npm run miniapp:lan\` 自动生成，请勿手工保留重要修改。\n` +
      `// 真机调试：手机与电脑需要连接同一个局域网（同一 WiFi）。\n` +
      `// 发布上线前请运行 \`npm run miniapp:lan:clear\` 清空此地址。\n` +
      body,
    "utf8"
  );
}

function readCurrentConfig() {
  try {
    const content = readFileSync(targetFile, "utf8");
    return /localApiBaseUrl\s*=\s*"([^"]*)"/.exec(content)?.[1] ?? "";
  } catch {
    return "";
  }
}

async function checkReachability(baseUrl) {
  const target = `${baseUrl}/api/health`;
  try {
    const response = await fetch(target, {
      signal: AbortSignal.timeout(4000)
    });
    if (!response.ok) {
      return { ok: false, detail: `HTTP ${response.status}` };
    }
    const payload = await response.json();
    return { ok: payload?.ok === true, detail: JSON.stringify(payload) };
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error)
    };
  }
}

async function connectivityHint() {
  // 只给出提示，不擅自修改系统网络与防火墙设置。
  return [
    "手机连不上时，按顺序排查：",
    "  1. 手机与电脑必须在同一个 WiFi；校园网常启用客户端隔离，此时手机无法访问电脑。",
    "     可改用手机热点让电脑连接，或用一台普通家用路由器组网。",
    "  2. 确认 API 已启动：npm run dev -w @guixun/api（监听 0.0.0.0:3001）。",
    "  3. 在手机上直接用浏览器打开上面的 API 地址，能看到 JSON 才说明网络通了。",
    "  4. 仍不通时再检查 Windows 防火墙是否放行 Node.js 入站（需管理员权限）：",
    '     New-NetFirewallRule -DisplayName "Guixun API 3001" -Direction Inbound -Protocol TCP -LocalPort 3001 -Action Allow',
    "  5. 开发者工具中勾选「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」。"
  ].join("\n");
}

async function main() {
  const options = parseArguments(process.argv.slice(2));

  if (options.clear) {
    writeLocalConfig("");
    console.log("已清空 config.local.ts 中的本地 API 地址。");
    console.log("小程序将回退到 config.ts 里按环境区分的默认地址。");
    return;
  }

  const candidates = detectLanAddresses();
  const chosen =
    options.ip.trim() || candidates[0]?.address || "";

  if (!chosen) {
    console.error(
      "没有探测到可用的局域网 IPv4 地址。请确认已连接 WiFi 或网线，或用 --ip 手动指定。"
    );
    process.exitCode = 1;
    return;
  }

  const baseUrl = `http://${chosen}:${options.port}`;

  console.log("探测到的局域网地址（按可能性排序）：");
  if (candidates.length === 0) {
    console.log("  （无）");
  }
  for (const candidate of candidates) {
    const marker = candidate.address === chosen ? " ← 使用" : "";
    console.log(
      `  ${candidate.address.padEnd(16)} ${candidate.name}  评分 ${candidate.score}${marker}`
    );
  }

  console.log(`\nAPI 地址：${baseUrl}`);

  if (!options.check) {
    writeLocalConfig(baseUrl);
    console.log(`已写入 ${path.relative(repositoryRoot, targetFile)}`);
  } else {
    console.log(
      `（--check 模式，未写文件；当前文件中为 "${readCurrentConfig() || "空"}"）`
    );
  }

  const health = await checkReachability(baseUrl);
  if (health.ok) {
    console.log(`\n✓ API 已在 ${baseUrl} 上响应：${health.detail}`);
    return;
  }

  console.log(`\n✗ 无法通过 ${baseUrl}/api/health 访问 API：${health.detail}`);
  console.log(`\n${await connectivityHint()}`);
}

await main();
