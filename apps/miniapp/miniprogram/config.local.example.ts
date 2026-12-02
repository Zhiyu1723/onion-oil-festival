// 真机调试地址模板。
//
// 需要真机连本机 API 时，把本文件复制为 config.local.ts，并把 apiBaseUrl
// 改成电脑在局域网中的地址（手机与电脑必须在同一个 WiFi 下）：
//
//   Copy-Item miniprogram\config.local.example.ts miniprogram\config.local.ts
//
// 也可以直接运行 `npm run miniapp:lan`，脚本会自动探测本机局域网 IP 并写入。
export const localApiBaseUrl = "http://192.168.1.100:3001";
