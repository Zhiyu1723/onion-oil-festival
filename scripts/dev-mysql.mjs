#!/usr/bin/env node
/**
 * 本地开发用的数据库管理脚本。
 *
 * 微信云托管**不支持挂载硬盘**，数据库必须用云托管 MySQL；
 * 而云托管 MySQL 是内网地址，本机连不上，测试不能直接跑在云上。
 * 因此本机需要一个 MySQL 兼容服务，这个脚本负责起停它。
 *
 * 用的是免安装的 MariaDB ZIP 版（与 MySQL 8.0 语法兼容，测试足够），
 * 放在 `.devtools/` 下，不污染系统、不需要管理员权限。
 *
 * ## 用法
 *
 *   node scripts/dev-mysql.mjs start     # 启动（已运行则直接返回）
 *   node scripts/dev-mysql.mjs stop      # 停止
 *   node scripts/dev-mysql.mjs status    # 查看状态
 *   node scripts/dev-mysql.mjs setup     # 首次：下载 + 解压 + 初始化 + 建库
 *
 * ## 为什么端口是 3307
 *
 * 留出 3306 给「以后可能在系统里装的正式 MySQL」，避免两者抢端口
 * 导致一个起不来、且报错难以定位。
 */

import { spawn, spawnSync } from "node:child_process";
import { createConnection } from "node:net";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const toolsDir = path.join(repoRoot, ".devtools");
const dataDir = path.join(toolsDir, "mariadb-data");
const tmpDir = path.join(toolsDir, "mariadb-tmp");

const PORT = Number.parseInt(process.env.DEV_MYSQL_PORT ?? "3307", 10);
const HOST = "127.0.0.1";
const DB_NAME = "lost_and_found";
const TEST_DB_NAME = "lost_and_found_test";
const APP_USER = "app";
const APP_PASSWORD = "apppw";

/** MariaDB 版本；与 TUNA 镜像上的目录名对应。 */
const MARIADB_VERSION = "11.4.14";
const MARIADB_DIR = `mariadb-${MARIADB_VERSION}-winx64`;

const MIRRORS = [
  `https://mirrors.tuna.tsinghua.edu.cn/mariadb/mariadb-${MARIADB_VERSION}/winx64-packages/${MARIADB_DIR}.zip`,
  `https://mirrors.ustc.edu.cn/mariadb/mariadb-${MARIADB_VERSION}/winx64-packages/${MARIADB_DIR}.zip`
];

function log(message) {
  process.stdout.write(`${message}\n`);
}

function fail(message, hint) {
  process.stderr.write(`\n✗ ${message}\n`);
  if (hint) {
    process.stderr.write(`${hint}\n`);
  }
  process.exit(1);
}

function binPath(name) {
  if (process.platform === "win32") {
    return path.join(toolsDir, MARIADB_DIR, "bin", `${name}.exe`);
  }
  return path.join(toolsDir, MARIADB_DIR, "bin", name);
}

/** 探测端口是否已被监听（有服务在跑就不用再起）。 */
function isPortOpen(port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: HOST, port });
    const done = (value) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

/**
 * 直接执行一条 SQL 并返回标准输出。
 *
 * 这里刻意不用 `--password=` 传密码，而是走 `MYSQL_PWD` 环境变量：
 * 命令行参数里的密码会出现在进程列表里，本机多人使用时会泄漏。
 */
function runSql(sql, { database = "", user = "root", password = "" } = {}) {
  const args = [
    `--host=${HOST}`,
    `--port=${PORT}`,
    `--user=${user}`,
    "--skip-ssl",
    "--batch",
    "--execute", sql
  ];
  if (database) {
    args.push(`--database=${database}`);
  }

  const environment = { ...process.env };
  if (password) {
    environment.MYSQL_PWD = password;
  } else {
    delete environment.MYSQL_PWD;
  }

  return spawnSync(binPath("mysql"), args, {
    encoding: "utf8",
    env: environment
  });
}

async function commandSetup() {
  mkdirSync(toolsDir, { recursive: true });

  // 1. 下载
  const zipPath = path.join(toolsDir, `${MARIADB_DIR}.zip`);
  const extracted = path.join(toolsDir, MARIADB_DIR);
  if (existsSync(binPath("mysqld"))) {
    log(`✓ 已解压：${MARIADB_DIR}`);
  } else {
    if (!existsSync(zipPath)) {
      log(`↓ 下载 MariaDB ${MARIADB_VERSION} …`);
      const { execFileSync } = await import("node:child_process");
      let downloaded = false;
      for (const url of MIRRORS) {
        try {
          log(`  尝试：${url}`);
          execFileSync(
            process.platform === "win32" ? "curl.exe" : "curl",
            ["-fL", "--retry", "2", "-o", zipPath, url],
            { stdio: "inherit" }
          );
          downloaded = true;
          break;
        } catch {
          log("  该镜像失败，换下一个");
        }
      }
      if (!downloaded) {
        fail(
          "所有镜像都下载失败",
          "可以手动下载 MariaDB/MySQL 的 ZIP 版，解压到 .devtools/ 下后重试。"
        );
      }
    }

    log("⇡ 解压 …");
    const { execFileSync } = await import("node:child_process");
    if (process.platform === "win32") {
      execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `Expand-Archive -Path '${zipPath}' -DestinationPath '${toolsDir}' -Force`
        ],
        { stdio: "inherit" }
      );
    } else {
      execFileSync("unzip", ["-q", "-o", zipPath, "-d", toolsDir], {
        stdio: "inherit"
      });
    }
    if (!existsSync(binPath("mysqld"))) {
      fail(`解压后没找到 ${binPath("mysqld")}`);
    }
  }

  // 2. 初始化数据目录
  if (existsSync(path.join(dataDir, "mysql"))) {
    log("✓ 数据目录已初始化");
  } else {
    log("⚙ 初始化数据目录 …");
    mkdirSync(dataDir, { recursive: true });
    const result = spawnSync(
      binPath("mariadb-install-db"),
      [`--datadir=${dataDir}`, "--password="],
      { stdio: "inherit" }
    );
    if (result.status !== 0) {
      fail("初始化数据目录失败");
    }
  }

  mkdirSync(tmpDir, { recursive: true });

  // 3. 起服务
  await commandStart();

  // 4. 建库与账号
  log("⚙ 建库与账号 …");
  const sql = [
    `CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;`,
    `CREATE DATABASE IF NOT EXISTS \`${TEST_DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;`,
    `CREATE USER IF NOT EXISTS '${APP_USER}'@'%' IDENTIFIED BY '${APP_PASSWORD}';`,
    `CREATE USER IF NOT EXISTS '${APP_USER}'@'localhost' IDENTIFIED BY '${APP_PASSWORD}';`,
    `CREATE USER IF NOT EXISTS '${APP_USER}'@'${HOST}' IDENTIFIED BY '${APP_PASSWORD}';`,
    ...["%", "localhost", HOST].flatMap((host) => [
      `GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${APP_USER}'@'${host}';`,
      `GRANT ALL PRIVILEGES ON \`${TEST_DB_NAME}\`.* TO '${APP_USER}'@'${host}';`,
      // 测试辅助模块会为每个测试文件新建一个独立库（`lf_test_*`），
      // 因此需要全局 CREATE 权限。仅本机开发如此；云托管 MySQL 上
      // 业务账号没有这个权限，也不应该有——schema 由部署流程负责。
      `GRANT CREATE ON *.* TO '${APP_USER}'@'${host}';`
    ]),
    "FLUSH PRIVILEGES;"
  ].join("\n");

  const result = runSql(sql);
  if (result.status !== 0) {
    fail(
      `建库失败：${result.stderr?.trim() || "未知原因"}`,
      "如果是密码问题，删掉 .devtools/mariadb-data 后重跑 setup。"
    );
  }

  log("\n✅ 就绪。");
  log(`   开发库：${DB_NAME}@${HOST}:${PORT}`);
  log(`   测试库前缀：lf_test_*（测试会自动新建）`);
  log(`   账号：${APP_USER} / ${APP_PASSWORD}`);
  log("\n   接下来：npm run serve（开发）  或  npm test（测试）");
}

async function commandStart() {
  if (!existsSync(binPath("mysqld"))) {
    fail(
      "还没安装本地数据库",
      "先执行：npm run db:setup"
    );
  }

  if (await isPortOpen(PORT)) {
    log(`✓ 已在运行（${HOST}:${PORT}）`);
    return;
  }

  mkdirSync(tmpDir, { recursive: true });

  log(`▶ 启动 mysqld（${HOST}:${PORT}）…`);
  // 三个条件缺一不可：
  //   - 异步 spawn：spawnSync 会**等子进程退出**，而 mysqld 是常驻进程，
  //     用 spawnSync 会永久挂住（这个坑踩过）；
  //   - stdio:"ignore"：本环境下带管道的子进程会创建失败，
  //     ignore 不是管道，因此可以正常启动；
  //   - detached + unref：服务脱离 Node 进程，脚本退出后数据库继续跑
  //     （否则退出终端就把数据库一起带走了）。
  const child = spawn(
    binPath("mysqld"),
    [
      `--datadir=${dataDir}`,
      // 必须显式指定 tmpdir：数据目录在 E 盘而系统 TEMP 在 C 盘时，
      // InnoDB 建临时文件会失败并报 "Unable to create temporary file"，
      // 表现为启动即退出且看不出原因。
      `--tmpdir=${tmpDir}`,
      `--port=${PORT}`,
      `--bind-address=${HOST}`
    ],
    { detached: true, stdio: "ignore" }
  );
  // 必须挂 error 监听：进程起不来时 spawn 只发 error 事件，
  // 不监听就会被当成「启动中」一直等到超时，看不出真实原因。
  child.on("error", (error) => {
    fail(`无法启动 mysqld：${error.message}`);
  });
  child.unref();

  // 等待端口就绪；首次启动要建 redo log，会慢一些。
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    if (await isPortOpen(PORT)) {
      log(`✓ 已启动（${HOST}:${PORT}）`);
      return;
    }
  }

  fail(
    "启动超时",
    [
      "排查方向：",
      `  1. 端口 ${PORT} 是否被别的程序占用`,
      `  2. 数据目录是否损坏：删掉 .devtools/mariadb-data 后重跑 npm run db:setup`,
      `  3. 未捕获的 mysqld 日志在 .devtools/mariadb-data/*.err`
    ].join("\n")
  );
}

async function commandStop() {
  if (!(await isPortOpen(PORT))) {
    log("• 未在运行");
    return;
  }

  log("⏹ 停止 mysqld …");
  // 走 mysqladmin shutdown 而不是杀进程：让 InnoDB 正常刷盘，
  // 否则下次启动可能要做崩溃恢复。
  spawnSync(
    binPath("mysqladmin"),
    [
      `--host=${HOST}`,
      `--port=${PORT}`,
      "--user=root",
      "--skip-ssl",
      "shutdown"
    ],
    { stdio: "ignore" }
  );

  // SHUTDOWN 会让连接立即断开，客户端因此可能报错，所以以端口是否关闭为准。
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (!(await isPortOpen(PORT))) {
      log("✓ 已停止");
      return;
    }
  }

  fail(
    "停止超时",
    "可以手工结束 mysqld 进程（Stop-Process -Name mysqld -Force），或重启机器。"
  );
}

async function commandStatus() {
  const open = await isPortOpen(PORT);
  log(`本地数据库：${open ? "运行中" : "未运行"}  (${HOST}:${PORT})`);
  if (!open) {
    return;
  }
  const result = runSql("SELECT VERSION() AS version;", {
    user: APP_USER,
    password: APP_PASSWORD,
    database: DB_NAME
  });
  // 注意：mysql 客户端会把 "WARNING: option --ssl-verify-server-cert is disabled"
  // 写到 stderr，但退出码仍是 0。这里以**能否查到版本**为准，
  // 而不是以 stderr 是否为空为准——否则会误报「连不上」。
  const version = result.stdout?.trim().split("\n").pop()?.trim() ?? "";
  if (version) {
    log(`版本：${version}`);
    log(`账号 ${APP_USER} 可连接 ${DB_NAME}`);
  } else {
    log(`⚠ 端口开着但账号连不上：${result.stderr?.trim() || "无输出"}`);
    log("  若数据目录是新建的，先执行：npm run db:setup");
  }
}

const command = process.argv[2] ?? "status";
const commands = {
  setup: commandSetup,
  start: commandStart,
  stop: commandStop,
  status: commandStatus
};

const handler = commands[command];
if (!handler) {
  fail(
    `未知命令 "${command}"`,
    `可用命令：${Object.keys(commands).join(" / ")}`
  );
}

await handler();
