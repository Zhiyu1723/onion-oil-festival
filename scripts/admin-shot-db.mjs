/**
 * 给截图脚本建一个干净的库，并把连接参数以 JSON 打到 stdout。
 *
 * 单独成一个脚本是为了让 Python 侧的截图代码不必处理 Node 的模块解析：
 * `test-database.ts` 导出的 `createTestDatabase` 需要 tsx 才能加载 `.ts`。
 *
 * 用 JSON 而不是「按行解析」：库名里可能含连字符，参数值将来也可能出现
 * 空格或冒号，用行分隔的键值对迟早会解析错。
 */
import { createTestDatabase } from "../apps/api/test/helpers/test-database.js";

const testDatabase = await createTestDatabase({ label: "admin_shot" });
// 截图期间不需要这个连接；不关掉进程不会退出。
await testDatabase.close();

process.stdout.write(
  JSON.stringify({
    name: testDatabase.name,
    address: process.env.TEST_MYSQL_ADDRESS?.trim() || "127.0.0.1:3307",
    username: process.env.TEST_MYSQL_USERNAME?.trim() || "app",
    password: process.env.TEST_MYSQL_PASSWORD ?? "apppw"
  })
);
