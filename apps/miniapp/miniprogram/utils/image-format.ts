/**
 * 图片格式的纯函数判断，不依赖任何小程序 API，便于直接测试。
 */

export type ImageMime = "image/png" | "image/jpeg" | "image/webp";

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * 把 base64 前缀解码成字节。
 *
 * 小程序基础库没有全局 `atob`，而这里只需要读开头几个字节，
 * 因此用一个最小实现，避免依赖宿主环境。
 *
 * 需要注意 base64 的 `=` 填充不是字母表字符：尾部不足一组的编码会以
 * `=` 结尾（例如 14 字节的 JPEG 会编码成 `...AAAAAA=`）。
 * 若把它当作非法字符直接放弃，就会漏判这类输入。
 */
function decodeBase64Prefix(base64: string, maxBytes: number): number[] | null {
  const prefix = base64
    .replace(/\s/g, "")
    .slice(0, Math.ceil(maxBytes / 3) * 4 + 4);
  const bytes: number[] = [];

  for (let index = 0; index + 4 <= prefix.length; index += 4) {
    const values = [0, 1, 2, 3].map((offset) => {
      const char = prefix[index + offset] ?? "";
      if (char === "=") {
        return 0;
      }
      return BASE64_ALPHABET.indexOf(char);
    });
    if (values.some((value) => value < 0)) {
      return null;
    }

    const [a = 0, b = 0, c = 0, d = 0] = values;
    bytes.push((a << 2) | (b >> 4));
    bytes.push(((b & 15) << 4) | (c >> 2));
    bytes.push(((c & 3) << 6) | d);
    if (bytes.length >= maxBytes) {
      break;
    }
  }

  return bytes;
}

/**
 * 从 base64 内容按魔数判断图片格式。
 *
 * 注意：base64 每 4 个字符对应 3 个字节，不能拿字符下标直接跟文件头偏移
 * 对齐（WebP 尤其容易错），所以必须先解码成字节再比较。
 */
export function sniffImageMime(base64: string): ImageMime | null {
  const bytes = decodeBase64Prefix(base64, 16);
  if (!bytes || bytes.length < 12) {
    return null;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

/**
 * 结合「微信报告的格式」与「真实字节」决定最终的 MIME 类型。
 *
 * 优先用 `wx.getImageInfo().type`（它是最可靠的来源），拿不到再按字节嗅探。
 *
 * **无法识别时返回 null，而不是退回 image/jpeg。** 这一点很重要：
 * 如果一张 GIF / HEIC 图片被标成 image/jpeg，服务端会照此存成 `.jpg`，
 * 但文件内容并不是 JPEG——浏览器渲染不出来，而整条链路上不会有任何报错。
 * 静默产出打不开的图片，比明确拒绝这张图片更糟。
 *
 * 纯函数，不依赖 wx，可直接测试。
 */
export function resolveImageMime(
  reportedType: unknown,
  base64: string
): ImageMime | null {
  const type = String(reportedType ?? "").toLowerCase();

  if (type === "png") {
    return "image/png";
  }
  if (type === "webp") {
    return "image/webp";
  }
  if (type === "jpg" || type === "jpeg") {
    return "image/jpeg";
  }

  // 微信没给出可用结果（未知类型、空值，或它自己也没识别出来）：
  // 退回按真实字节判断。
  return sniffImageMime(base64);
}
