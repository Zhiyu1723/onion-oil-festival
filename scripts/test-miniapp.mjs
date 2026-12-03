/**
 * 运行小程序通道测试（云托管 / 域名两条路）。
 *
 * ## 为什么需要这个包装脚本
 *
 * 这两组测试必须**改写** `apps/miniapp/miniprogram/config.local.ts`：
 * 走云托管还是走域名由那个文件里的 `cloudEnvId` 决定，而它是**编译期常量**
 * （`config.ts` 顶部 import 后直接读），没法靠传参切换。只能临时改文件、
 * 再 import 真实模块来跑。
 *
 * 由此带来两个必须在这里解决的问题：
 *
 * 1. **并发会互相覆盖**。两个测试文件若同时跑，会争抢同一个配置文件，
 *    先跑的写入被后跑的还原，结果是两边都读到错的配置。实测会直接挂死。
 *    所以这里串行执行（`--test-concurrency=1`）。
 *
 * 2. **不能弄丢开发者本机的局域网 IP**。`config.local.ts` 里通常存着
 *    `npm run miniapp:lan` 探测出来的局域网地址，是校内演示要用的。
 *    所以本脚本先把整个文件备份到内存，跑完无论成功失败都原样写回
 *    （放在 finally 里，中途报错也不丢）。
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");
const configPath = path.join(
  repoRoot,
  "apps",
  "miniapp",
  "miniprogram",
  "config.local.ts"
);
const testDirectory = path.join(repoRoot, "apps", "miniapp", "test");

const hadConfig = existsSync(configPath);
const originalConfig = hadConfig ? readFileSync(configPath, "utf8") : null;

/** 测试文件都放在这个目录下，取全部以便将来新增时自动纳入。 */
const testFiles = readdirSync(testDirectory)
  .filter((name) => name.endsWith(".test.ts"))
  .sort()
  // 只有改写 config.local.ts 的那两个文件对顺序敏感（它们必须串行，
  // 见上面的第 1 点），其余文件顺序无关。排序保证每次运行顺序一致，
  // 避免偶发失败难以复现。
  .map((name) => path.join(testDirectory, name));

if (testFiles.length === 0) {
  console.error(`没有在 ${testDirectory} 下找到任何 *.test.ts，测试目录可能被改动了。`);
  process.exit(1);
}

function restoreConfig() {
  try {
    if (originalConfig !== null) {
      writeFileSync(configPath, originalConfig, "utf8");
    }
  } catch (error) {
    console.error("还原 config.local.ts 失败，请检查该文件内容：", error);
  }
}

const exitCode = await new Promise((resolve) => {
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--test",
      // 串行：两个文件会改写同一个配置文件，并发会互相覆盖。
      "--test-concurrency=1",
      ...testFiles
    ],
    { cwd: repoRoot, stdio: "inherit" }
  );
  child.on("error", (error) => {
    console.error("启动测试失败：", error);
    resolve(1);
  });
  child.on("close", (code) => resolve(code ?? 1));
});

// 无论成功、失败还是抛错，都要把开发者本来的配置写回去。
restoreConfig();

if (exitCode !== 0) {
  console.error(
    "小程序通道测试未通过。若是「云托管模式下出现了 wx.request」，" +
      "说明有入口没走 callContainer —— 那正是「不在以下 request 合法域名列表中」的成因。"
  );
}
process.exit(exitCode);
