/**
 * 访客门禁（Gate）。
 *
 * 目标：只有通过身份认证的人才能使用平台。
 *
 * ## 设计取向：默认拒绝
 *
 * 判定顺序是「先看是不是公开路径，不是的话一律要求已认证」，
 * 而不是「逐个列出需要保护的路径」。区别很重要：
 * 将来新增一个 `/api/items/statistics` 之类的接口时，
 * 前者自动受保护，后者会**默认裸奔**——而漏保护一个接口
 * 就等于把整库数据暴露出去。
 */

/** 认证相关的接口本身必须公开，否则无法登录。 */
export const IDENTITY_EXEMPT_PREFIXES = [
  "/api/auth/",
  "/api/health"
] as const;

/**
 * 管理后台走独立的 `ADMIN_TOKEN` 鉴权，不受访客门禁约束。
 *
 * 否则会出现一个死结：管理员还没登录清华身份，
 * 却连「管理后台要口令」这个提示都拿不到。
 */
export const ADMIN_PREFIX = "/api/admin/";

export interface GateDecision {
  allowed: boolean;
  /** 拒绝时返回的状态码与对外错误码。 */
  status?: number;
  code?: string;
  message?: string;
}

export interface GateOptions {
  /** 门禁是否启用。关闭时一律放行（仅用于本地调试）。 */
  enabled: boolean;
  /** 访客是否已通过身份认证。 */
  isAuthenticated: boolean;
}

/**
 * 判断一次请求是否放行。
 *
 * 只做纯函数判断，不碰数据库也不碰 reply——
 * 这样判定规则可以被单测穷举，而不是靠读中间件代码猜。
 */
export function decideGate(
  request: { method: string; url: string },
  options: GateOptions
): GateDecision {
  // 只读的静态资源与上传的图片不设门禁：
  // 页面壳要先能加载出来，才轮得到「请登录」这一步；
  // 图片资源本身也不是隐私数据（详情接口仍然受保护）。
  if (!request.url.startsWith("/api/")) {
    return { allowed: true };
  }

  if (!options.enabled) {
    return { allowed: true };
  }

  if (request.url.startsWith(ADMIN_PREFIX)) {
    return { allowed: true };
  }

  if (IDENTITY_EXEMPT_PREFIXES.some((prefix) => request.url.startsWith(prefix))) {
    return { allowed: true };
  }

  if (options.isAuthenticated) {
    return { allowed: true };
  }

  return {
    allowed: false,
    status: 401,
    code: "IDENTITY_REQUIRED",
    message: "请先通过清华大学用户电子身份服务系统登录"
  };
}
