import { existsSync } from "node:fs";
import path from "node:path";
import { describeLoginMode } from "./auth.js";
import { buildServer } from "./server.js";

const environmentPaths = [
  path.resolve(process.cwd(), ".env"),
  path.resolve(process.cwd(), "../../.env"),
  path.resolve(import.meta.dirname, "../../../.env")
];
const environmentPath = [...new Set(environmentPaths)].find(existsSync);
if (environmentPath) {
  process.loadEnvFile(environmentPath);
}

// 端口。云托管注入 `PORT`，官方 Node 示例用的是 `process.env.PORT || 80`，
// 所以默认值取 80：容器里没读到 PORT 变量时，监听 80 才是它期望的端口。
// 本机开发由 .env 里的 PORT=3001 覆盖，行为不变。
const port = Number(process.env.PORT ?? 80);
// 默认监听全部网卡：手机真机调试需要从局域网访问本机 API。
// 只想本机访问时设 HOST=127.0.0.1。
const host = process.env.HOST ?? "0.0.0.0";
const app = await buildServer({ logger: true });

try {
  await app.listen({ port, host });
  // 明确打印当前登录模式：配置 AppID/AppSecret 后需要重启才会切换，
  // 启动日志能立刻确认有没有生效。
  app.log.info(`登录模式：${describeLoginMode()}`);
} catch (error) {
  app.log.error(error);
  process.exitCode = 1;
}
