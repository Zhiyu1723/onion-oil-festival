import { randomBytes, timingSafeEqual } from "node:crypto";

/**
 * 管理页的口令认证。
 *
 * 管理页能改、能删全站数据，所以**不能**复用普通用户会话——任何拿到
 * 小程序会话的人都能进管理页是不可接受的。
 *
 * 这里用一条独立的、部署时配置的口令（`ADMIN_TOKEN`）：
 *   - 通过 `Authorization: Bearer <口令>` 提交；
 *   - 比较用 `timingSafeEqual`，避免按字符逐位比较造成的时序侧信道——
 *     口令是唯一凭据，泄漏代价是整库数据；
 *   - 未配置 `ADMIN_TOKEN` 时不开放管理页（返回明确的配置提示），
 *     而不是回退到「无口令即可访问」。
 */
export interface AdminEnvironment {
  ADMIN_TOKEN?: string;
}

export interface AdminAuthService {
  /** 是否已配置管理口令。未配置时管理页整体不可用。 */
  readonly configured: boolean;
  /** 校验口令是否正确。 */
  verify(token: string | null | undefined): boolean;
}

/** 口令最小长度：太短的口令在局域网内很容易被猜中。 */
const MIN_TOKEN_LENGTH = 8;

export function createAdminAuthService(
  environment: AdminEnvironment = process.env
): AdminAuthService {
  const token = environment.ADMIN_TOKEN?.trim() ?? "";
  const configured = token.length >= MIN_TOKEN_LENGTH;

  return {
    configured,

    verify(candidate) {
      if (!configured) {
        return false;
      }
      const value = String(candidate ?? "");
      if (!value) {
        return false;
      }

      // timingSafeEqual 要求两边长度一致，否则直接抛错。
      // 长度本身不是秘密（口令长度固定），所以先比长度不会泄漏有用信息。
      const expected = Buffer.from(token, "utf8");
      const actual = Buffer.from(value, "utf8");
      if (expected.length !== actual.length) {
        return false;
      }
      return timingSafeEqual(expected, actual);
    }
  };
}

/** 生成一个足够强的随机口令，供 `npm run admin:token` 使用。 */
export function generateAdminToken(): string {
  return randomBytes(24).toString("hex");
}

/** 从 `Authorization: Bearer <口令>` 里取出口令。 */
export function readAdminToken(headers: Record<string, unknown>): string | null {
  const authorization = headers.authorization;
  if (typeof authorization !== "string") {
    return null;
  }
  if (!authorization.startsWith("Bearer ")) {
    return null;
  }
  const token = authorization.slice("Bearer ".length).trim();
  return token || null;
}
