import { existsSync } from "node:fs";
import path from "node:path";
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

const port = Number(process.env.PORT ?? 3001);
// 默认监听全部网卡：手机真机调试需要从局域网访问本机 API。
// 只想本机访问时设 HOST=127.0.0.1。
const host = process.env.HOST ?? "0.0.0.0";
const app = await buildServer({ logger: true });

try {
  await app.listen({ port, host });
} catch (error) {
  app.log.error(error);
  process.exitCode = 1;
}
