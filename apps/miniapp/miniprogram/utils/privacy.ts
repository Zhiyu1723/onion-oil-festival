/**
 * 隐私授权的待处理回调。
 *
 * 微信基础库的约束：`resolve({ event: 'agree' })` 必须带上一个真实
 * `<button open-type="agreePrivacyAuthorization">` 的 id，且该按钮必须
 * 已经被用户点击过；否则隐私接口不会继续执行。
 *
 * 因此这里只保存「当前等待授权的隐私接口」的回调，由 privacy-gate 组件
 * 在用户点击同意按钮后统一结算。
 */
export interface PrivacyResolveOptions {
  event: "agree" | "disagree" | "exposureAuthorization";
  buttonId?: string;
}

export type PrivacyResolver = (options: PrivacyResolveOptions) => void;

let pendingResolver: PrivacyResolver | null = null;

/** 组件注册监听后把 resolve 交到这里保存。 */
export function setPendingResolver(resolver: PrivacyResolver | null): void {
  pendingResolver = resolver;
}

/** 取出并清空待处理回调，避免重复结算同一个隐私接口。 */
export function takePendingResolver(): PrivacyResolver | null {
  const resolver = pendingResolver;
  pendingResolver = null;
  return resolver;
}

/** 打开微信官方的《用户隐私保护指引》。 */
export function openPrivacyContract(): void {
  wx.openPrivacyContract({
    fail() {
      wx.showToast({
        title: "暂时无法打开隐私说明",
        icon: "none",
      });
    },
  });
}
