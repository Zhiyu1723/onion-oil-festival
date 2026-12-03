#!/usr/bin/env node
/**
 * 一键启动：拉起 API 服务，并打印当前局域网地址与管理口令。
 *
 * 为什么需要它：局域网 IP 是动态分配的，每次换网络都会变；
 * 手动 `ipconfig` 再拼地址既慢又容易搞错（拿到虚拟网卡/VPN 的地址就白忙）。
 * 这里统一算出「对方最可能访问到的那个地址」，并在服务起来后**实际验证一次**，
 * 只列出确认可达的地址。
 *
 * 用法：
 *   npm run serve            # 启动并打印地址
 *   npm run serve -- --port 3002
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const root = process.cwd();

/* ------------------------------------------------------------------ */
/* 参数                                                                */
/* ------------------------------------------------------------------ */

function readFlag(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) {
    return fallback;
  }
  return process.argv[index + 1] ?? fallback;
}

/** 读取 .env 里的键。只做简单解析，够用且不引入依赖。 */
function readEnvFile() {
  const envPath = path.join(root, ".env");
  if (!existsSync(envPath)) {
    return {};
  }
  const values = {};
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const matched = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!matched) {
      continue;
    }
    let value = matched[2].trim();
    // 去掉成对的引号：写 .env 时带引号很常见，
    // 但 API 直接使用 process.env，不会替我们脱引号。
    const quoted = /^(["'])(.*)\1$/.exec(value);
    if (quoted) {
      value = quoted[2];
    }
    values[matched[1]] = value;
  }
  return values;
}

const fileEnv = readEnvFile();
const port = Number(readFlag("port", process.env.PORT ?? fileEnv.PORT ?? 3001));
const host = process.env.HOST ?? fileEnv.HOST ?? "0.0.0.0";

/**
 * 启动 API 时的工作目录。
 *
 * **必须是 `apps/api`**：API 用 `process.cwd()` 推算数据库与上传目录的位置
 * （见 server.ts 的 `path.resolve(process.cwd(), "data", ...)`）。
 * 从仓库根目录启动会让它连到 `./data/...` —— 那是另一个空库，
 * 表现为「一起服务数据就没了」。`npm run dev -w @guixun/api` 也是
 * 以 `apps/api` 为工作目录运行的（已实测），这里保持一致。
 */
const apiDir = path.join(root, "apps", "api");

/* ------------------------------------------------------------------ */
/* 局域网地址                                                          */
/* ------------------------------------------------------------------ */

function isPrivateV4(address) {
  const [a, b] = address.split(".").map(Number);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/**
 * 虚拟网卡与隧道网段。
 * 这些地址普通设备访问不到，必须排除，否则会打印一个「看起来对」但连不上的地址。
 */
function isVirtualV4(address) {
  const [a, b] = address.split(".").map(Number);
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  if (a === 198 && (b === 18 || b === 19)) return true; // 基准测试网段
  if (a === 169 && b === 254) return true; // 链路本地
  return false;
}

/** 网卡名里带这些词的多半是虚拟机/隧道，降权但保留。 */
const VIRTUAL_NAME = /virtual|vmware|hyper-v|vethernet|wsl|docker|loopback|tunnel|tap|vpn|zerotier|tailscale/i;

function isUsableV4(address) {
  return (
    net.isIPv4(address) &&
    !address.startsWith("127.") &&
    !isVirtualV4(address)
  );
}

/**
 * 列出候选局域网地址。
 *
 * 这里只负责「找出所有可能的地址并粗略排序」，不负责判断哪个能用：
 * 真正可用的地址由服务启动后的 TCP 探测确认，避免打印出
 * 「看起来对但连不上」的虚拟网卡地址。
 */
function listLanAddresses() {
  const candidates = new Map();

  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal || !isUsableV4(entry.address)) {
        continue;
      }
      candidates.set(entry.address, {
        address: entry.address,
        name,
        virtual: VIRTUAL_NAME.test(name)
      });
    }
  }

  /**
   * 排序只做粗排：虚拟网卡排后面、非私有网段排后面。
   * 「哪个地址真的能用」不靠猜——服务起来后逐个 TCP 探测，
   * 只有连得上的才会被打印。
   */
  return [...candidates.values()].sort((a, b) => {
    const score = (item) =>
      (item.virtual ? 50 : 0) + (isPrivateV4(item.address) ? 0 : 10);
    return score(a) - score(b);
  });
}

/* ------------------------------------------------------------------ */
/* 可用性探测                                                          */
/* ------------------------------------------------------------------ */

/**
 * 用 TCP 连接判断地址+端口是否真的可用。
 *
 * 不用 HTTP 请求：这里只关心「连不连得上」，TCP 握手足够，
 * 也避免依赖 fetch 的超时行为。
 */
function probePort(hostname, port_, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: hostname, port: port_ }, () => {
      socket.end();
      resolve(true);
    });
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      resolve(false);
    });
    socket.on("error", () => resolve(false));
  });
}

async function waitForServer(attempts = 60) {
  for (let index = 0; index < attempts; index += 1) {
    if (await probePort("127.0.0.1", port, 1200)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* 输出                                                                */
/* ------------------------------------------------------------------ */

const RESET = "\u001b[0m";
const BOLD = "\u001b[1m";
const DIM = "\u001b[2m";
const GREEN = "\u001b[32m";
const YELLOW = "\u001b[33m";
const RED = "\u001b[31m";
const CYAN = "\u001b[36m";

function line() {
  console.log(`${DIM}${"─".repeat(64)}${RESET}`);
}

function describeToken() {
  const token = (process.env.ADMIN_TOKEN ?? fileEnv.ADMIN_TOKEN ?? "").trim();
  if (!token) {
    return null;
  }
  if (token.length < 8) {
    return { token, tooShort: true };
  }
  return { token, tooShort: false };
}

/**
 * 登录门禁状态。
 *
 * 判定逻辑必须与服务端一致（见 server.ts 的 readLoginRequired），
 * 否则横幅会告诉你「门禁已开启」而实际没有——那比不显示更糟。
 */
function describeLogin() {
  const raw = (process.env.LOGIN_REQUIRED ?? fileEnv.LOGIN_REQUIRED ?? "")
    .trim()
    .toLowerCase();
  const required = raw === "" || !["0", "false", "no", "off"].includes(raw);

  // 服务端是否具备真实的微信登录能力：缺 AppSecret 时会退化成设备级本地会话。
  const appSecret = (process.env.WX_APPSECRET ?? fileEnv.WX_APPSECRET ?? "").trim();

  return { required, wechatLogin: appSecret.length > 0 };
}

async function printBanner() {
  const candidates = listLanAddresses();
  const reachable = [];
  for (const candidate of candidates) {
    // 服务器已起来，逐个真实探测：只有连得上的才值得打印。
    if (await probePort(candidate.address, port)) {
      reachable.push(candidate);
    }
  }

  const tokenInfo = describeToken();

  console.log("");
  line();
  console.log(`${BOLD}  寻物 · 失物招领服务已启动${RESET}`);
  line();
  console.log("");
  console.log(`  ${BOLD}本机浏览器${RESET}`);
  console.log(`    管理后台   ${CYAN}http://localhost:${port}/admin${RESET}`);
  console.log(`    站点首页   ${CYAN}http://localhost:${port}/${RESET}`);

  console.log("");
  if (reachable.length === 0) {
    console.log(`  ${YELLOW}局域网地址${RESET}`);
    console.log(`    ${YELLOW}未探测到可用的局域网地址。${RESET}`);
    console.log(`    可能原因：只连了本机、防火墙拦了 ${port} 端口，或 HOST=127.0.0.1。`);
    if (host === "127.0.0.1") {
      console.log(`    当前 HOST=127.0.0.1，只允许本机访问——改成 0.0.0.0 才能给局域网用。`);
    }
  } else {
    console.log(`  ${BOLD}局域网地址${RESET}${DIM}（发给同一个网络里的其他人）${RESET}`);
    reachable.forEach((candidate, index) => {
      const tag = index === 0 ? `${GREEN}← 优先用这个${RESET}` : `${DIM}（备用网卡）${RESET}`;
      console.log(`    管理后台   ${CYAN}http://${candidate.address}:${port}/admin${RESET}  ${tag}`);
      console.log(`    ${DIM}网卡：${candidate.name}${RESET}`);
    });
  }

  console.log("");
  console.log(`  ${BOLD}管理口令${RESET}`);
  if (!tokenInfo) {
    console.log(`    ${YELLOW}尚未设置。${RESET}运行 ${CYAN}npm run admin:token${RESET} 生成后重启本服务。`);
  } else if (tokenInfo.tooShort) {
    console.log(`    ${YELLOW}当前口令少于 8 位，服务端视为未配置，管理页不可用。${RESET}`);
    console.log(`    运行 ${CYAN}npm run admin:token${RESET} 重新生成。`);
  } else {
    console.log(`    ${BOLD}${tokenInfo.token}${RESET}`);
    console.log(`    ${DIM}粘贴到管理页的输入框即可。别发到群里。${RESET}`);
  }

  console.log("");
  console.log(`  ${BOLD}登录门禁${RESET}`);
  const gate = describeLogin();
  if (!gate.required) {
    console.log(`    ${YELLOW}已关闭${RESET}${DIM}（LOGIN_REQUIRED=0）——任何人都能直接读写数据${RESET}`);
  } else if (gate.wechatLogin) {
    console.log(`    ${GREEN}已开启${RESET}  登录方式：${BOLD}微信登录${RESET}${DIM}（wx.login 静默完成，真实 openid）${RESET}`);
  } else {
    console.log(`    ${GREEN}已开启${RESET}  登录方式：${BOLD}开发模式本地会话${RESET}`);
    console.log(`    ${YELLOW}⚠ 缺少 WX_APPSECRET，当前不校验真实微信身份${RESET}${DIM}——任何设备都能拿到会话，仅适合本地开发${RESET}`);
  }
  console.log(`    ${DIM}未登录访问接口会返回 401；管理后台走上面的口令，不受影响${RESET}`);

  console.log("");
  console.log(`  ${BOLD}手机真机调试${RESET}${DIM}（小程序需要 API 地址）${RESET}`);
  if (reachable.length > 0) {
    console.log(`    ${CYAN}npm run miniapp:lan${RESET}  ${DIM}会自动写入当前地址到 config.local.ts${RESET}`);
  } else {
    console.log(`    ${DIM}先让局域网地址可用，再运行 npm run miniapp:lan${RESET}`);
  }
  console.log("");
  console.log(`  ${DIM}退出：Ctrl+C${RESET}`);
  line();
  console.log("");
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

// 先占位检查端口，避免把「端口被占用」的报错埋在一堆日志里。
if (await probePort("127.0.0.1", port, 700)) {
  console.log("");
  console.log(`${YELLOW}  端口 ${port} 上已经有服务在响应了。${RESET}`);
  console.log(`  如果那是之前遗留的进程，它跑的可能是旧代码（管理页会 404）。`);
  console.log(`  先停掉它：在任务管理器里结束 node.exe，或执行`);
  console.log(`    ${CYAN}Stop-Process -Name node -Force${RESET}  ${DIM}（会结束所有 node 进程，注意影响）${RESET}`);
  console.log("");
  process.exit(1);
}

const forwarded = process.argv
  .slice(2)
  .filter((argument) => argument !== "--port" && !/^\d+$/.test(argument));

const child = spawn(
  process.execPath,
  ["--import", "tsx", "src/index.ts", ...forwarded],
  {
    // 必须是 apiDir，理由见上面 apiDir 的说明。
    cwd: apiDir,
    env: { ...process.env, ...fileEnv, PORT: String(port), HOST: host },
    stdio: ["inherit", "inherit", "inherit"]
  }
);

const ready = await waitForServer();

if (!ready) {
  console.log("");
  console.log(`${RED}  服务在规定时间内没有响应，请检查上面的日志。${RESET}`);
  child.kill();
  process.exit(1);
}

await printBanner();

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    child.kill();
  });
}

child.on("exit", (code) => {
  process.exit(code ?? 0);
});
