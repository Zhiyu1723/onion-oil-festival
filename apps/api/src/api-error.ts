/** 带 HTTP 状态与稳定错误码的业务异常。 */
export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly code = "BAD_REQUEST"
  ) {
    super(message);
    this.name = "ApiError";
  }
}
