/**
 * 隐私授权队列（纯逻辑，不依赖任何微信 API）。
 *
 * 从 `utils/privacy.ts` 中拆出来，是为了让「多个隐私接口同时挂起」这类
 * 容易出错的行为可以被直接测试——微信环境下 `wx` 是全局对象，
 * 逻辑留在里面就只能靠真机手测。
 *
 * 背景：触发 `onNeedPrivacyAuthorization` 的隐私接口会进入 pending 状态，
 * 必须由开发者调用 resolve 才会继续。多个接口可以同时 pending，
 * 因此这里用队列保存全部回调，而不是只保留最后一个。
 */

export interface PrivacyResolveOptions {
  event: "agree" | "disagree" | "exposureAuthorization";
  buttonId?: string;
}

export type PrivacyResolver = (options: PrivacyResolveOptions) => void;

export interface PrivacyQueueOptions {
  /** 队列由空变为非空，或完成结算时触发。 */
  onVisibilityChange?: (visible: boolean) => void;
}

export interface PrivacyQueue {
  /** 记录一个等待授权的隐私接口。 */
  add(resolver: PrivacyResolver, referrer?: string): void;
  hasPending(): boolean;
  pendingCount(): number;
  /** 触发授权的接口或组件名，供界面说明「为什么要授权」。 */
  referrer(): string;
  /** 一次性结算全部待处理回调。 */
  settle(options: PrivacyResolveOptions): void;
}

export function createPrivacyQueue(
  options: PrivacyQueueOptions = {}
): PrivacyQueue {
  let resolvers: PrivacyResolver[] = [];
  let lastReferrer = "";

  const notify = (visible: boolean) => {
    options.onVisibilityChange?.(visible);
  };

  return {
    add(resolver, referrer = "") {
      const wasEmpty = resolvers.length === 0;
      resolvers.push(resolver);
      if (referrer) {
        lastReferrer = referrer;
      }
      // 只在由空变非空时通知，避免多个接口连续触发时重复弹窗。
      if (wasEmpty) {
        notify(true);
      }
    },

    hasPending() {
      return resolvers.length > 0;
    },

    pendingCount() {
      return resolvers.length;
    },

    referrer() {
      return lastReferrer;
    },

    settle(settleOptions) {
      if (resolvers.length === 0) {
        return;
      }
      // 先清空再逐个调用：回调里若再次触发授权，不会被本次结算吞掉。
      const current = resolvers;
      resolvers = [];
      for (const resolver of current) {
        resolver(settleOptions);
      }
      notify(false);
    }
  };
}
