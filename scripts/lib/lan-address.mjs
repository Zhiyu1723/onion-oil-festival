/**
 * 校验「将要打进小程序包里的 API 地址」是否还是本机当前地址。
 *
 * ## 为什么需要
 *
 * 域名模式下 API 地址是电脑在局域网里的 IP，而它是 **DHCP 分配**的：
 * 校园网实测租约只有 1 小时。同一个网络里续租基本会拿到同一个地址，
 * 但**换 WiFi / 换教学楼 / 重启路由之后就可能变**。
 *
 * 麻烦在于这个地址是**编译期**写进 `config.local.ts` 的，上传预览时被一起
 * 打包进去。地址一旦变了而没人发现，表现是「预览包打开后一直连不上 API」，
 * 而报错信息（合法域名 / 网络错误）指向的方向跟「IP 变了」毫无关系——
 * 很容易去查域名配置、查服务器、查防火墙，最后才想到是地址过期。
 *
 * 所以在**上传之前**就比对一次：配置里的地址 vs 网卡上真实的地址。
 */
import { networkInterfaces } from "node:os";

/**
 * 取本机所有可用于局域网访问的 IPv4 地址。
 *
 * 过滤掉回环（127.）与链路本地（169.254.，那是没拿到 DHCP 时的自动地址），
 * 它们不可能是手机要访问的地址。
 */
export function localIpv4Addresses() {
  const found = [];
  for (const addresses of Object.values(networkInterfaces())) {
    for (const entry of addresses ?? []) {
      if (entry.family !== "IPv4" || entry.internal) {
        continue;
      }
      if (entry.address.startsWith("169.254.")) {
        continue;
      }
      found.push(entry.address);
    }
  }
  return found;
}

/** 从形如 `http://101.5.205.116:3001` 的地址里取出主机部分。 */
function hostOf(url) {
  const match = /^[a-z]+:\/\/([^/:]+)/i.exec(String(url ?? "").trim());
  return match?.[1] ?? "";
}

/**
 * 比对配置地址与本机地址，返回一行可直接打印的提示。
 *
 * 返回 `null` 表示不需要提示（云托管 / 回环地址 / 地址仍然匹配）。
 *
 * 注意**不把回环地址当成问题**：开发者工具模拟器就是要连 127.0.0.1，
 * 那是正常配置。只有「填的是一个具体局域网 IP、但本机已经没有这个 IP」才值得警告。
 */
export function describeAddressFreshness({ apiBaseUrl, usesCloudContainer }) {
  if (usesCloudContainer) {
    return null;
  }

  const host = hostOf(apiBaseUrl);
  if (!host || host === "127.0.0.1" || host === "localhost") {
    return null;
  }

  const current = localIpv4Addresses();
  if (current.includes(host)) {
    return `✓ 这个地址在本机网卡上仍然存在（当前网卡地址：${current.join("、")}）`;
  }

  return (
    `✗ 注意：${host} 已经不在本机网卡上了。\n` +
    `    本机当前地址：${current.length > 0 ? current.join("、") : "（没有可用的局域网地址）"}\n` +
    "    这个地址是 DHCP 分配的，换 WiFi 或换网络后会变。继续上传的话，\n" +
    "    预览包会连不上 API，而且报错信息不会提到「IP 变了」。\n" +
    "    处理：先运行 npm run miniapp:lan 重新探测并写入当前地址，再上传。"
  );
}
