/**
 * 云托管调用的「就绪闸门」。
 *
 * ## 要解决的问题
 *
 * `wx.cloud.callContainer` / `wx.cloud.uploadFile` 在 `wx.cloud.init` **完成之前**
 * 调用会失败，报错是官方的这句：
 *
 *     Cloud API isn't enabled
 *
 * 而这个报错**极易被误判**：它读起来像「你没开通云开发」，实际含义是
 * 「云能力还没初始化好」。官方文档在 `wx.cloud.init` 处写明：
 *
 * > init 过程是异步的，需要等待 init 完成才可以发起调用
 *
 * 并且官方在示例封装里给了一段**针对该报错重试**的代码：
 *
 * > 如果错误信息为未初始化，则等待 300ms 再次尝试，因为 init 过程是异步的
 *
 * 说明这不是理论风险，而是官方预期内会遇到的时序问题。
 *
 * 本项目的调用时序正好会撞上：`app.ts` 的 `onLaunch` 里 init 之后紧接着
 * 就 `void bootstrapSession()`（登录请求），而登录就是一次 callContainer。
 * 因此第一个请求有可能比 init 先到。
 *
 * ## 这里怎么做
 *
 * 1. 提供一个可等待的闸门：调用方可先 `await ensureCloudContainerReady()`，
 *    再发请求；
 * 2. 同一个 Promise 被复用，多个并发调用只 init 一次；
 * 3. 兜住「还没就绪」的报错并重试若干次——即使某条代码路径忘了等待闸门，
 *    也不会因为一次时序竞争就彻底失败。
 *
 * 做成纯函数并接受注入的 cloud 对象，是为了能直接跑测试（小程序 API
 * 在 Node 里不存在）。
 */

/** 官方示例用的重试间隔与次数。 */
const RETRY_DELAY_MS = 300;
const MAX_RETRY = 3;

/** 就绪闸门：同一个 Promise 复用，保证 init 只跑一次。 */
let readyPromise: Promise<void> | null = null;

/**
 * 判断一个报错是否属于「云能力尚未就绪」。
 *
 * 只认这一种字符串：官方示例用的就是它，写宽了会把真正的配置错误
 * （比如服务名写错）也吞掉、变成无意义的重试。
 */
export function isCloudNotReadyError(error: unknown): boolean {
  const message = String(
    (error as { errMsg?: unknown })?.errMsg ?? error ?? ""
  );
  return message.includes("Cloud API isn't enabled");
}

/**
 * 取得 `wx.cloud`。
 *
 * 有些基础库/环境下云能力未注入，此时 `wx.cloud` 是 undefined 或空对象，
 * 直接调用会抛 `not a function`，报错完全看不出原因。这里翻译成人能看懂的
 * 说明，避免又变成「连不上服务器，请检查网络」这种误导性提示。
 */
function getCloud(): WxCloud | null {
  const cloud = (wx as unknown as { cloud?: WxCloud }).cloud;
  if (!cloud || typeof cloud.init !== "function") {
    return null;
  }
  return cloud;
}

/**
 * 确保云托管可以发起调用。可重复调用，只会真正 init 一次。
 *
 * `envId` 为空表示当前不是云托管模式——调用方应当先判断
 * `useCloudContainer()`，这里返回一个已决议的 Promise 以免误用。
 */
export function ensureCloudContainerReady(envId: string): Promise<void> {
  if (readyPromise) {
    return readyPromise;
  }

  readyPromise = new Promise<void>((resolve, reject) => {
    if (!envId) {
      resolve();
      return;
    }

    const cloud = getCloud();
    if (!cloud) {
      reject(
        new Error(
          "当前基础库没有注入 wx.cloud，无法使用云托管通道（请确认基础库版本 ≥ 2.23.0）"
        )
      );
      return;
    }

    try {
      // init 可能是同步完成，也可能返回 Promise。两种都兼容：有 then 就等它。
      const result = cloud.init({ env: envId, traceUser: true }) as unknown;
      if (result && typeof (result as Promise<void>).then === "function") {
        (result as Promise<void>).then(() => resolve(), reject);
        return;
      }
      resolve();
    } catch (error) {
      reject(error);
    }
  });

  // 初始化失败就别把失败的 Promise 永久缓存：否则一次偶发失败会让整个
  // 会话再也不能用云通道。清掉它，下次调用可以重新尝试。
  readyPromise.catch(() => {
    readyPromise = null;
  });

  return readyPromise;
}

/**
 * 带重试地发起一次云调用。
 *
 * 抽出来是为了让 `callContainer` 和 `uploadFile` 共用同一套时序兜底逻辑
 * ——两处各写一份迟早会走偏。
 *
 * @param envId 云托管环境 ID
 * @param invoke 真正发起调用的函数，接收云对象
 * @param attempt 当前是第几次（内部递归用，调用方不用传）
 */
export function callCloudWithRetry<T>(
  envId: string,
  invoke: (cloud: WxCloud) => Promise<T>,
  attempt = 0
): Promise<T> {
  return ensureCloudContainerReady(envId)
    .then(() => {
      const cloud = getCloud();
      if (!cloud) {
        // 闸门通过却仍拿不到云对象：属于环境不支持，重试没有意义。
        throw new Error(
          "当前基础库没有注入 wx.cloud，无法使用云托管通道（请确认基础库版本 ≥ 2.23.0）"
        );
      }
      return invoke(cloud);
    })
    .catch((error) => {
      // 「还没就绪」是已知的时序问题，值得重试；其他错误直接抛出。
      if (isCloudNotReadyError(error) && attempt < MAX_RETRY) {
        return new Promise<T>((resolve, reject) => {
          setTimeout(() => {
            callCloudWithRetry(envId, invoke, attempt + 1).then(resolve, reject);
          }, RETRY_DELAY_MS);
        });
      }
      throw error;
    });
}

/** 仅供测试：重置闸门，让下一个用例从干净状态开始。 */
export function resetCloudReadyForTests(): void {
  readyPromise = null;
}
