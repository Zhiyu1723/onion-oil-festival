// 本地配置模板（不要提交真实值）。
//
// 需要真机连本机 API 时，把本文件复制为 config.local.ts，并把 localApiBaseUrl
// 改成电脑在局域网中的地址（手机与电脑必须在同一个 WiFi 下）：
//
//   Copy-Item miniprogram\config.local.example.ts miniprogram\config.local.ts
//
// 也可以直接运行 `npm run miniapp:lan`，脚本会自动探测本机局域网 IP 并写入。
//
// 两个常量各管一种运行模式，**同一时间只用一个**：
//
// 1. cloudEnvId —— 云托管环境 ID。填上之后小程序走 wx.cloud.callContainer，
//    不再需要域名、HTTPS 证书，也不需要在后台配置服务器域名。正式发布用这个。
//    环境 ID 在「微信云托管控制台 → 环境 → 环境设置」可以看到，
//    形如 `prod-1g2h3i4j5k`。
//
// 2. localApiBaseUrl —— 局域网调试地址。只用于开发版真机调试：
//    手机连本机 API，需要在开发者工具里勾选「不校验合法域名」。
//    留空表示不用这个模式。
//
// 两个都留空时，会退回 config.ts 里按环境区分的默认地址（开发版 127.0.0.1）。
export const cloudEnvId = "";
export const localApiBaseUrl = "";
