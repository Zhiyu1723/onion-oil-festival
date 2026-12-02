/**
 * 隐私授权的微信侧接线。
 *
 * 队列逻辑放在 `privacy-queue.ts`（纯逻辑、可测），这里只负责与 `wx` 交互。
 *
 * 微信基础库的关键约束（依据官方类型定义中的说明）：
 *
 * 1. `resolve({ event: 'agree' })` 必须带上一个真实
 *    `<button open-type="agreePrivacyAuthorization">` 的 id，且该按钮必须
 *    已经被用户点击过；否则隐私接口不会继续执行。
 * 2. 触发 `onNeedPrivacyAuthorization` 的隐私接口会进入 **pending** 状态，
 *    只有开发者调用 `resolve` 之后才会继续。注册了监听却不 resolve，
 *    该接口就会一直挂住。
 * 3. `wx.onNeedPrivacyAuthorization` 是**覆盖式注册**：重复注册只有最后一次
 *    生效；而**多个隐私接口可以同时处于 pending**。
 *
 * 因此监听只在 `app.ts` 注册一次，而不是由每个页面的组件各自注册——
 * 组件注册会在每次进入页面时覆盖前者，返回旧页面后监听即失效。
 */
import {
  createPrivacyQueue,
  type PrivacyResolver
} from "./privacy-queue";

export type {
  PrivacyResolveOptions,
  PrivacyResolver
} from "./privacy-queue";

/** 真实运行时签名：onNeedPrivacyAuthorization(resolve, eventInfo)。 */
export interface PrivacyAuthorizationEventInfo {
  referrer?: string;
}

export type NeedPrivacyAuthorizationListener = (
  resolve: PrivacyResolver,
  eventInfo?: PrivacyAuthorizationEventInfo
) => void;

type VisibilityListener = (visible: boolean) => void;
const visibilityListeners = new Set<VisibilityListener>();

const queue = createPrivacyQueue({
  onVisibilityChange(visible) {
    for (const listener of visibilityListeners) {
      listener(visible);
    }
  }
});

/**
 * 已安装的 miniprogram-api-typings 把该回调标注为只接收一个
 * `GeneralCallbackResult`，与基础库实际行为不符。这里集中处理这个类型缺口，
 * 避免在每个使用点各写一次断言；官方类型修正后可直接删除本函数。
 */
export function registerPrivacyListener(
  listener: NeedPrivacyAuthorizationListener
): void {
  const register = wx.onNeedPrivacyAuthorization as unknown as (
    callback: NeedPrivacyAuthorizationListener
  ) => void;
  register(listener);
}

/** 记录一个等待用户授权的隐私接口，并通知界面弹出授权窗口。 */
export function addPendingResolver(
  resolver: PrivacyResolver,
  referrer = ""
): void {
  queue.add(resolver, referrer);
}

export function hasPendingResolver(): boolean {
  return queue.hasPending();
}

export function getPrivacyReferrer(): string {
  return queue.referrer();
}

/** 一次性结算全部待处理回调，用户只做了一次授权动作。 */
export function settlePendingResolvers(
  options: Parameters<typeof queue.settle>[0]
): void {
  queue.settle(options);
}

/**
 * 订阅授权窗口的显示状态。
 *
 * 由页面上的 privacy-gate 组件在 `attached` 时订阅、`detached` 时退订；
 * 同一时刻只有一个页面在栈顶，因此只有当前页面会收到通知。
 */
export function subscribePrivacyVisibility(
  listener: VisibilityListener
): () => void {
  visibilityListeners.add(listener);
  return () => {
    visibilityListeners.delete(listener);
  };
}

/** 打开微信官方的《用户隐私保护指引》。 */
export function openPrivacyContract(): void {
  wx.openPrivacyContract({
    fail() {
      wx.showToast({
        title: "暂时无法打开隐私说明",
        icon: "none"
      });
    }
  });
}
