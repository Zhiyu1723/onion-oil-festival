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
  // 云托管的这个报错**读起来像配置问题，实际是时序问题**。
  // 官方文档原文是「init 过程是异步的，需要等待 init 完成才可以发起调用」，
  // 所以这句话的含义是「云能力还没初始化好」，而不是「你没开通云开发」。
  // 按字面理解会跑去查云环境配置，方向完全错。
  if (/cloud api isn't enabled/i.test(message)) {
    return "云托管尚未初始化完成，请稍后重试（若持续失败，请确认基础库版本 ≥ 2.23.0 且云环境 ID 正确）";
  }
  return "无法连接服务器，请检查网络或 API 地址";
}

/**
 * 解释 `wx.chooseMedia` 的失败原因。
 *
 * 返回 `null` 表示「用户取消」——这是正常操作，不该弹错误提示。
 * 返回字符串表示要展示给用户的说明。
 *
 * 区分这几种情况很关键，因为处理方式完全不同：
 *   - `fail api scope`：**不是权限问题**，也不是用户拒绝。是微信后台的
 *     《用户隐私保护指引》没有声明该接口要采集的信息类型（照片/视频），
 *     微信于是直接拒绝调用，授权弹窗根本不会出现。要去后台补声明。
 *     真机上实测踩过：原来把它报成「请检查相册权限」，
 *     结果一直去查手机权限设置，而权限完全正常。
 *   - `auth deny` 之类：才是真的系统权限被拒。
 */
export function describeChooseMediaFailure(errMsg: unknown): string | null {
  const message = String(errMsg ?? "");

  if (/cancel/i.test(message)) {
    return null;
  }
  if (/api scope/i.test(message)) {
    return "微信后台的《用户隐私保护指引》尚未声明「照片/视频信息」，选图接口被拒绝";
  }
  if (/auth|permission|deny/i.test(message)) {
    return "没有取得图片，请检查相册或相机权限";
  }
  return `无法读取图片：${message || "未知原因"}`;
}
