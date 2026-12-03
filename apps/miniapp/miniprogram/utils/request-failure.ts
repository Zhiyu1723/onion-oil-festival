/**
 * 把 `wx.request` 的 fail 原因翻译成人能看懂的说明。
 *
 * 纯函数，不依赖小程序 API，便于直接测试。
 *
 * 这里最要紧的是把「域名被微信拦下」和「真的连不上」分开。
 * 两者的处理方式完全相反：
 *
 *   - **域名被拦**：网络其实是**好的**（手机浏览器能打开同一个地址），
 *     问题在小程序的域名校验。要么换 HTTPS 已备案域名并在微信后台配置，
 *     要么改用「真机调试」而不是「预览」。
 *   - **真的连不上**：网络或地址不对，先确认手机与电脑在同一网络。
 *
 * 原来的实现把两者都报成「无法连接服务器，请检查网络或 API 地址」，
 * 会让人反复去查网络，而网络明明没问题。真机上实测踩过这个坑。
 */
export function describeRequestFailure(errMsg: unknown): string {
  const message = String(errMsg ?? "");

  // 微信域名校验失败时 errMsg 形如：
  //   request:fail url not in domain list
  //   request:fail 域名不合法
  // 注意「合法域名」与「域名不合法」字序相反、互不包含，必须分别匹配。
  // 只写其中一个会漏判，退回成误导人的「请检查网络」。
  if (/domain|url not in|合法域名|域名不合法|不在以下/i.test(message)) {
    return "该地址不在小程序的合法域名列表中（预览/体验版强制校验，需 HTTPS 且域名已在微信后台配置）";
  }
  if (/timeout/i.test(message)) {
    return "服务器响应超时，请确认手机与电脑在同一网络";
  }
  return "无法连接服务器，请检查网络或 API 地址";
}
