/**
 * 决定服务监听的网卡地址。
 *
 * 为什么要单独抽出来并做校验：容器里如果只监听 `127.0.0.1`（回环），
 * **平台的路由层与健康检查都连不上它**，请求会以 connection refused 失败，
 * 而进程本身活得好好的、日志也正常打印「listening」——极难从日志看出问题。
 *
 * 腾讯云 CloudBase Run 的部署排查文档把这条单列为一条结论：
 * 「Bind address `127.0.0.1` inside the container makes the platform probe fail
 * even when local `curl` inside the namespace would work.」
 *
 * 本地开发确实需要 `127.0.0.1`（只想自己访问），所以不能无条件强制 0.0.0.0；
 * 但「本地配置被带进了托管环境」和「托管环境注入了回环地址」这两种情况必须
 * 纠正过来，否则线上就是不可用。这里按「是否在托管环境」区分处理。
 */

/**
 * 只在容器里出现、由托管平台注入的变量。
 *
 * **不要**把 `MYSQL_ADDRESS` 之类的业务配置列进来：本地 `.env` 里也有它，
 * 会导致本地开发被误判成托管环境（实测踩过——本地 `HOST=127.0.0.1` 被改写，
 * 局域网真机调试随之失效）。这里只认平台自己注入、用户不会自己设的变量。
 */
const CLOUD_MARKERS = ["CBR_ENV_ID"] as const;

export interface ResolveBindHostOptions {
  /** 环境变量来源，默认 `process.env`。测试时传入假对象。 */
  env?: NodeJS.ProcessEnv;
  /** 覆盖托管环境判定，便于测试。 */
  cloud?: boolean;
}

export interface BindHostResolution {
  /** 最终使用的监听地址。 */
  host: string;
  /** 是否因为地址在容器内不可达而被改写。 */
  overridden: boolean;
  /** 被丢弃的原始值（没有改写时为 undefined）。 */
  requested?: string;
  /** 是否是托管环境。 */
  cloud: boolean;
}

/**
 * 判断某个监听地址是否**只对本机可见**。
 *
 * 覆盖常见的回环写法；`localhost` 也一并算进去，因为它同样只解析到回环，
 * 在容器里与 `127.0.0.1` 等价。
 */
export function isLoopbackOnly(host: string | undefined): boolean {
  if (!host) {
    return false;
  }
  const normalized = host.trim().toLowerCase();
  if (normalized === "localhost") {
    return true;
  }
  // IPv6 回环（含带方括号的写法）
  if (normalized === "::1" || normalized === "[::1]") {
    return true;
  }
  // 整个 127.0.0.0/8 都是回环
  return /^127(\.\d{1,3}){3}$/.test(normalized);
}

/** 托管环境判定：出现任一平台注入的变量即认为在容器里。 */
export function isCloudRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return CLOUD_MARKERS.some((key) => Boolean(env[key]));
}

export function resolveBindHost(options: ResolveBindHostOptions = {}): BindHostResolution {
  const env = options.env ?? process.env;
  const cloud = options.cloud ?? isCloudRuntime(env);
  const requested = env.HOST;

  // 托管环境里回环地址不可达：忽略它，监听全部网卡。
  if (cloud && isLoopbackOnly(requested)) {
    return { host: "0.0.0.0", overridden: true, requested, cloud };
  }

  return { host: requested ?? "0.0.0.0", overridden: false, cloud };
}

/**
 * 生成一行可读的监听说明，写进启动日志。
 *
 * 日志是唯一能从外部确认这件事的手段，所以把「改写过」明确打出来，
 * 而不是让人对着 127.0.0.1 猜。
 */
export function describeBindHost(resolution: BindHostResolution): string {
  if (resolution.overridden) {
    return (
      `监听地址：0.0.0.0（已忽略 HOST=${resolution.requested}）` +
      "——回环地址在容器内无法被平台路由与健康检查访问，改用全部网卡"
    );
  }
  if (resolution.cloud && isLoopbackOnly(resolution.host)) {
    // 防御性分支：理论上前面的逻辑不会走到这里。
    return `监听地址：${resolution.host}（警告：托管环境下回环地址不可达）`;
  }
  return `监听地址：${resolution.host}`;
}
