import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * 访客身份提供者（Identity Provider）。
 *
 * ## 为什么要有这层抽象
 *
 * 计划用「清华大学用户电子身份服务系统」作为登录凭证，但该校身份系统
 * **不对个人第三方开放**：必须由学校分配 service 标识并登记回调地址，
 * 才可能走通认证流程。也就是说「写代码」和「拿到接入资格」是两件事，
 * 后者不在我们控制范围内。
 *
 * 因此把认证做成可插拔适配器：
 *   - 现在用 `development` / `sharedSecret` 跑通完整链路（门禁、会话、迁移）；
 *   - 拿到学校凭据后把 `IDENTITY_PROVIDER` 改成 `tsinghua-cas` 即可，
 *     上层门禁与业务代码一行都不用动。
 *
 * ## 一条不能越过的线
 *
 * 本模块**不提供**、将来也**不应添加**「自建登录页收集校园账号密码」的实现。
 * 那会把同学的校园网凭据收进一个未获授权的第三方系统；即便流程跑通，
 * 后果也比不做这个功能严重得多。真实的 CAS 登录页必须始终由学校托管，
 * 我们只接收学校签发的 ticket。
 */

/** 认证后的身份。 */
export interface VisitorIdentity {
  /** 提供者名称，如 `tsinghua-cas`。 */
  provider: string;
  /** 在提供者处的唯一标识（例如学工号）。 */
  subject: string;
  /** 展示名（可选）。真实 CAS 不一定返回，缺失时用 subject 兜底。 */
  displayName?: string;
  /** 该身份对应的服务端用户 ID（sessions.user_id 指向它）。 */
  userId: string;
  /** 用于写入 users.openid 的稳定标识，保证同一人重复登录映射到同一用户。 */
  openid: string;
}

/**
 * 发起登录的结果。
 *
 * `redirect` 表示要把浏览器/mini program 的 web-view 送到学校托管的登录页；
 * `complete` 表示不需要外部跳转（本地开发身份直接完成）。
 * 两者互斥，避免出现「既跳转又已完成」这种自相矛盾的状态。
 */
export type AuthorizationStart =
  | { kind: "redirect"; url: string; state: string }
  | { kind: "complete"; identity: VisitorIdentity };

export interface IdentityProvider {
  readonly name: string;
  /** 是否已具备完整配置。false 时必须拒绝放行，而不是降级放行。 */
  readonly configured: boolean;
  /** 配置缺失时给出的可读原因，用于启动日志与状态接口。 */
  readonly missing: string[];
  /** 发起登录。`returnUrl` 是认证完成后要回到的页面（由调用方决定）。 */
  begin(input: { returnUrl: string }): Promise<AuthorizationStart>;
  /**
   * 处理学校回调。
   *
   * `state` 用于确认这是我们自己发起的流程（防 CSRF）；
   * `ticket` 是学校签发的一次性票据，必须由**服务端**去学校校验。
   * 具体的校验地址由各提供者自己从配置里取（CAS 的 service 参数必须
   * 与登记值一致，不应由调用方传入，否则会被改成任意地址）。
   */
  complete(input: { state: string; ticket: string }): Promise<VisitorIdentity>;
}

/* ------------------------------------------------------------------ */
/* 身份映射                                                            */
/* ------------------------------------------------------------------ */

/**
 * 把提供者的身份映射成一个稳定的用户 ID。
 *
 * 复用 `users.openid` 这一列：它本来就是「外部身份系统的唯一标识」，
 * 加前缀只是为了区分来源，避免将来接入多个提供者时撞号。
 */
export function identityOpenId(provider: string, subject: string): string {
  return `${provider}:${subject}`;
}

/* ------------------------------------------------------------------ */
/* 开发身份                                                            */
/* ------------------------------------------------------------------ */

export interface DevIdentityEnvironment {
  /** 参与签名的密钥。缺省时用固定值，仅供本地开发。 */
  IDENTITY_DEV_SECRET?: string;
  IDENTITY_DEV_SUBJECT?: string;
}

/**
 * 本地开发用的身份提供者。
 *
 * 不访问任何外部系统，也不收集任何真实凭据：调用 `begin` 直接产出一个
 * 由 HMAC 签名的 ticket，`complete` 再验签。这样可以把**门禁、会话、
 * 数据迁移**这些真正属于我们职责的逻辑完整验证一遍，
 * 而把「拿不到学校凭据」这个外部依赖隔离在一个适配器后面。
 */
export function createDevIdentityProvider(
  environment: DevIdentityEnvironment = process.env,
  now: () => number = Date.now
): IdentityProvider {
  const secret = environment.IDENTITY_DEV_SECRET?.trim() || "dev-identity-secret";
  const fixedSubject = environment.IDENTITY_DEV_SUBJECT?.trim() || "";

  /** 待完成的登录流程，短时效，防止 state 被无限期复用。 */
  const pending = new Map<string, { expiresAt: number; subject: string }>();
  const STATE_TTL_MS = 10 * 60_000;

  function sign(state: string, subject: string): string {
    return createHmac("sha256", secret)
      .update(`${state}:${subject}`)
      .digest("hex");
  }

  function prune(): void {
    const current = now();
    for (const [state, entry] of pending) {
      if (entry.expiresAt <= current) {
        pending.delete(state);
      }
    }
  }

  return {
    name: "development",
    configured: true,
    missing: [],

    async begin() {
      prune();
      const state = randomBytes(16).toString("hex");
      const subject = fixedSubject || `dev-${randomBytes(4).toString("hex")}`;
      pending.set(state, { expiresAt: now() + STATE_TTL_MS, subject });
      return {
        kind: "redirect",
        state,
        // 指向本地回调，等价于「学校登录页把我们送回来」这一步。
        url: `/api/auth/dev/complete?state=${state}&ticket=${sign(state, subject)}`
      };
    },

    async complete({ state, ticket }) {
      prune();
      const entry = pending.get(state);
      if (!entry) {
        throw new Error("登录流程已失效，请重新发起登录");
      }
      const expected = sign(state, entry.subject);
      const actual = String(ticket ?? "");
      const expectedBuffer = Buffer.from(expected, "utf8");
      const actualBuffer = Buffer.from(actual, "utf8");
      const ok =
        expectedBuffer.length === actualBuffer.length &&
        timingSafeEqual(expectedBuffer, actualBuffer);
      if (!ok) {
        throw new Error("登录凭据校验失败");
      }
      pending.delete(state);

      const subject = entry.subject;
      return {
        provider: "development",
        subject,
        displayName: `开发身份 ${subject}`,
        userId: randomUUID(),
        openid: identityOpenId("development", subject)
      };
    }
  };
}

/* ------------------------------------------------------------------ */
/* 清华大学 CAS                                                        */
/* ------------------------------------------------------------------ */

export interface TsinghuaEnvironment {
  /**
   * 学校为**我们的应用**分配的 service 标识（等价于 client id）。
   *
   * 必须由学校登记，不能自己编：CAS 只会把 ticket 发给白名单里的 service。
   */
  THU_CAS_SERVICE?: string;
  /**
   * 认证服务的基地址，默认清华认证中心。
   *
   * 保留可配置是为了：校内可能有测试环境；也便于在测试里指向本地假服务，
   * 从而覆盖「验签成功 / 验签失败」两条分支而不必真的连学校。
   */
  THU_CAS_BASE_URL?: string;
  /** 我们自己的公网回调地址（必须与学校登记的一致）。 */
  THU_CAS_CALLBACK_URL?: string;
}

/**
 * 清华大学 CAS 适配器。
 *
 * 流程（标准 CAS 2.0）：
 *   1. 浏览器跳转到 `<base>/cas/login?service=<service>`
 *   2. 学校托管页面完成认证，带 `?ticket=ST-xxx` 跳回我们的 service
 *   3. 我们的**服务端**调 `<base>/cas/serviceValidate?service=&ticket=`
 *      验证票据，拿到学工号
 *
 * 第 3 步必须在服务端做：ticket 只能校验一次，且校验请求要带 service，
 * 放前端做既会暴露票据也无法保证一致性。
 *
 * ## 配置不全时不会「凑合能用」
 *
 * 缺 service 或回调地址时 `configured=false`，`begin` 直接抛错。
 * 这样它永远不会退化成一个把用户送到非学校地址的表单。
 */
export function createTsinghuaCasProvider(
  environment: TsinghuaEnvironment = process.env,
  fetchImpl: typeof fetch = fetch
): IdentityProvider {
  const service = environment.THU_CAS_SERVICE?.trim() ?? "";
  const baseUrl = (environment.THU_CAS_BASE_URL?.trim() ||
    "https://auth.tsinghua.edu.cn").replace(/\/+$/, "");
  const callbackUrl = environment.THU_CAS_CALLBACK_URL?.trim() ?? "";

  const missing: string[] = [];
  if (!service) {
    missing.push("THU_CAS_SERVICE（学校分配的 service 标识）");
  }
  if (!callbackUrl) {
    missing.push("THU_CAS_CALLBACK_URL（必须与学校登记的回调地址一致）");
  }

  const configured = missing.length === 0;

  return {
    name: "tsinghua-cas",
    configured,
    missing,

    async begin({ returnUrl: _returnUrl }) {
      if (!configured) {
        throw new Error(
          `清华大学身份认证尚未配置完整，缺少：${missing.join("、")}`
        );
      }
      const state = randomBytes(16).toString("hex");
      // service 参数按 CAS 约定带上 state，回调时用它确认这是我们的流程。
      const target = new URL(`${baseUrl}/cas/login`);
      target.searchParams.set("service", `${callbackUrl}?state=${state}`);
      return { kind: "redirect", url: target.toString(), state };
    },

    async complete({ ticket }) {
      if (!configured) {
        throw new Error(
          `清华大学身份认证尚未配置完整，缺少：${missing.join("、")}`
        );
      }
      if (!ticket) {
        throw new Error("学校认证没有返回票据");
      }

      const validate = new URL(`${baseUrl}/cas/serviceValidate`);
      validate.searchParams.set("service", callbackUrl);
      validate.searchParams.set("ticket", ticket);

      const response = await fetchImpl(validate.toString(), {
        headers: { accept: "application/xml,text/xml,*/*" }
      });
      if (!response.ok) {
        throw new Error(`票据校验请求失败（HTTP ${response.status}）`);
      }
      const xml = await response.text();

      // CAS 成功响应里是 cas:user；失败响应里是 cas:authenticationFailure。
      // 先判断失败，避免把错误响应里的文本误当学号。
      const failure = /<cas:authenticationFailure[^>]*>([\s\S]*?)<\/cas:authenticationFailure>/.exec(
        xml
      );
      if (failure) {
        throw new Error(`学校认证未通过：${failure[1]?.trim() ?? ""}`);
      }

      const user = /<cas:user>([\s\S]*?)<\/cas:user>/.exec(xml);
      const subject = user?.[1]?.trim() ?? "";
      if (!subject) {
        // 没解析出学号就失败：绝不能把「解析不到」当成「校验通过」。
        throw new Error("学校认证响应里没有可识别的用户标识");
      }

      return {
        provider: "tsinghua-cas",
        subject,
        displayName: subject,
        userId: randomUUID(),
        openid: identityOpenId("tsinghua-cas", subject)
      };
    }
  };
}

/* ------------------------------------------------------------------ */
/* 统一入口                                                            */
/* ------------------------------------------------------------------ */

export type IdentityProviderName = "development" | "tsinghua-cas";

export interface IdentityEnvironment
  extends DevIdentityEnvironment,
    TsinghuaEnvironment {
  /**
   * 选用哪个提供者。
   *
   * 默认 `development`：校内演示阶段不需要真实身份，
   * 避免在拿到学校授权之前就启用真实认证流程。
   */
  IDENTITY_PROVIDER?: string;
}

export function resolveIdentityProviderName(
  environment: IdentityEnvironment = process.env
): IdentityProviderName {
  const raw = environment.IDENTITY_PROVIDER?.trim().toLowerCase();
  if (raw === "tsinghua-cas" || raw === "tsinghua") {
    return "tsinghua-cas";
  }
  return "development";
}

export function createIdentityProvider(
  environment: IdentityEnvironment = process.env,
  fetchImpl: typeof fetch = fetch
): IdentityProvider {
  return resolveIdentityProviderName(environment) === "tsinghua-cas"
    ? createTsinghuaCasProvider(environment, fetchImpl)
    : createDevIdentityProvider(environment);
}
