import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describeLoginMode } from "./auth.js";
import { describeBindHost, resolveBindHost } from "./bind.js";
import { buildServer } from "./server.js";
import { describeStorageConfig } from "./storage.js";

const environmentPaths = [
  path.resolve(process.cwd(), ".env"),
  path.resolve(process.cwd(), "../../.env"),
  path.resolve(import.meta.dirname, "../../../.env")
];
const environmentPath = [...new Set(environmentPaths)].find(existsSync);
if (environmentPath) {
  loadEnvFileWithoutBom(environmentPath);
}

/**
 * 读取 .env，并**剥掉可能存在的 UTF-8 BOM**。
 *
 * 为什么需要这个包装：用记事本之类的 Windows 编辑器保存 .env 会写入 BOM
 * （字节 `ef bb bf`），而 `process.loadEnvFile` 不会剥掉它——BOM 会粘在
 * **第一个键名**上，于是那一行被静默忽略。症状是「明明写了这个变量，
 * 服务却说不存在」，而且**没有任何报错**，极难定位。
 *
 * 实测（Node 24）：带 BOM 的 .env 里 MYSQL_PASSWORD 读出来是 undefined，
 * 去掉 BOM 后正常。注意值里的 `!` 等字符本身没有问题，只有 BOM 会触发。
 */
function loadEnvFileWithoutBom(filePath: string): void {
  const raw = readFileSync(filePath, "utf8");
  if (!raw.startsWith("\uFEFF")) {
    process.loadEnvFile(filePath);
    return;
  }
  // 有 BOM：解析去掉 BOM 后的内容。用 path 形式直接喂字符串会污染真实
  // 进程环境之外的东西，因此这里手动按行解析，行为与 loadEnvFile 一致。
  for (const line of raw.slice(1).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const separator = trimmed.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const key = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim();
    // 已存在的环境变量优先：云托管注入的变量不应被本地 .env 覆盖。
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

// 端口。云托管注入 `PORT`，官方 Node 示例用的是 `process.env.PORT || 80`，
// 所以默认值取 80：容器里没读到 PORT 变量时，监听 80 才是它期望的端口。
// 本机开发由 .env 里的 PORT=3001 覆盖，行为不变。
const port = Number(process.env.PORT ?? 80);
// 监听地址。默认全部网卡（手机真机调试需要从局域网访问）。
// 关键点：**托管环境里必须忽略回环地址**——容器只绑 127.0.0.1 时，平台路由
// 与健康检查都连不上它，表现为请求 connection refused，而进程和日志都正常。
// 细节与实测依据见 bind.ts。
const bind = resolveBindHost();
const app = await buildServer({ logger: true });

try {
  await app.listen({ port, host: bind.host });
  app.log.info(describeBindHost(bind));
  // 明确打印当前登录模式：配置 AppID/AppSecret 后需要重启才会切换，
  // 启动日志能立刻确认有没有生效。
  app.log.info(`登录模式：${describeLoginMode()}`);
  // 同理，图片存到哪儿也要在启动时确认。云托管不支持挂载硬盘，
  // 线上落到本地磁盘意味着图片会在容器重建后消失。
  app.log.info(describeStorageConfig());
} catch (error) {
  app.log.error(error);
  process.exitCode = 1;
}
