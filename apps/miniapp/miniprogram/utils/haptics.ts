/**
 * 触觉反馈。
 *
 * ## 为什么只做两处
 *
 * 触觉和音效一样，是「有意义才给」的资源。每次点击都震一下，用户几天内就会
 * 学会无视它 —— 那时它对真正重要的时刻（发布成功、删除完成）也一起失效了。
 * 所以这里只暴露两个语义化的入口，而不是一个通用的 `vibrate()`：
 * 想加新调用点，必须先在调用处说明它属于哪一类，避免随手使用把它稀释掉。
 *
 * ## 一个诚实的限制
 *
 * WWDC 讲多模态反馈时的要求是视觉、声音、触觉**在同一帧**发生。小程序做不到：
 * `wx.vibrateShort` 是异步 API，只能保证「紧接着」调用，无法与 toast 渲染对齐。
 * 实测差异通常在几十毫秒内，多数设备上察觉不到，但它确实不是严格的同帧。
 *
 * 另外 `type` 参数（heavy / medium / light）从基础库 2.13.0 起才支持，且部分
 * 安卓机型只有一种强度 —— 传了也不会报错，只是被忽略。
 */

/** 类型声明里未必有 wx.vibrateShort（旧基础库 / 部分环境），运行时再判一次。 */
type VibrateShortApi = (options?: {
  type?: "heavy" | "medium" | "light";
  fail?: () => void;
}) => void;

function vibrate(type: "heavy" | "medium" | "light"): void {
  const api = (wx as unknown as { vibrateShort?: VibrateShortApi })
    .vibrateShort;
  if (typeof api !== "function") {
    return;
  }
  try {
    api({
      type,
      // 震动失败绝不能让主流程失败：用户可能关了震动权限，或在静音模式。
      fail: () => undefined
    });
  } catch {
    // 同上：这里的异常没有处理价值，也不能冒泡到业务流程。
  }
}

/**
 * 一个动作**成功完成**了（发布、认领提交、删除）。
 * 这是最值得给触觉的时刻：用户刚做了一个有分量的决定，需要确认它落地了。
 */
export function hapticSuccess(): void {
  vibrate("medium");
}

/**
 * 一个**破坏性且不可撤销**操作正在执行（关闭信息、删除信息）。
 * 用更重的震动，让手指在视觉确认之前就先感觉到「这次不一样」。
 */
export function hapticDestructive(): void {
  vibrate("heavy");
}
