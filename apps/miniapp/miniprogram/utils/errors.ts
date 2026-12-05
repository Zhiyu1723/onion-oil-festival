/**
 * 请求相关的错误类型。
 *
 * ## 为什么单独一个文件
 *
 * `ApiError` 原先定义在 `api.ts` 里。当 `location.ts` 也需要抛同一种错误时，
 * 就出现了一个循环依赖：`api.ts` 要用 `location.ts` 的取坐标能力，
 * `location.ts` 又要用 `api.ts` 的 `ApiError`。
 *
 * 循环依赖在小程序里不会立刻报错，而是表现为**某个模块在运行时是 undefined**
 * —— 排查起来很费劲。把双方都要用的东西下沉到独立模块是更省事的解法。
 *
 * `api.ts` 仍然重新导出 `ApiError`，页面原有的 `import { ApiError } from "utils/api"`
 * 不受影响。
 */

/**
 * 一次 API 调用失败。
 *
 * `statusCode` 为 0 表示请求根本没发出或没收到响应（网络问题），
 * 与「服务端返回了 4xx」是两类完全不同的失败。
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly statusCode = 0,
    readonly code = "REQUEST_FAILED"
  ) {
    super(message);
    this.name = "ApiError";
  }
}
