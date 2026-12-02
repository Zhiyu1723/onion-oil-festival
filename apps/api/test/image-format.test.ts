import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveImageMime,
  sniffImageMime
} from "../../miniapp/miniprogram/utils/image-format.js";

/** 用真实文件头字节构造 base64，避免依赖字符串前缀的巧合。 */
function base64Of(bytes: number[]): string {
  return Buffer.from(bytes).toString("base64");
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff, 0xe0];
const WEBP_MAGIC = [0x52, 0x49, 0x46, 0x46];
const GIF_MAGIC = [0x47, 0x49, 0x46, 0x38];

test("图片格式嗅探：按真实字节识别 PNG / JPEG / WebP", () => {
  const png = base64Of([...PNG_MAGIC, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const jpeg = base64Of([...JPEG_MAGIC, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  // WebP 的关键是前 4 字节 RIFF 与第 8–11 字节 WEBP，
  // 中间的 4 字节是文件长度，这里故意填非零值。
  const webp = base64Of([
    ...WEBP_MAGIC,
    0x20,
    0x00,
    0x00,
    0x00,
    0x57,
    0x45,
    0x42,
    0x50,
    0,
    0,
    0,
    0
  ]);

  assert.equal(sniffImageMime(png), "image/png");
  assert.equal(sniffImageMime(jpeg), "image/jpeg");
  assert.equal(
    sniffImageMime(webp),
    "image/webp",
    "WebP 判定不能依赖字符下标，必须按字节偏移比较"
  );
});

test("图片格式嗅探：真实 1x1 PNG 能被识别", () => {
  // 一张真实的 1x1 透明 PNG。
  const realPng =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  assert.equal(sniffImageMime(realPng), "image/png");
});

test("图片格式嗅探：不支持的格式与垃圾输入返回 null", () => {
  // GIF 不在服务端接受范围内，应当返回 null 由调用方兜底。
  assert.equal(sniffImageMime(base64Of([...GIF_MAGIC, 0x39, 0x61, 0, 0, 0, 0, 0, 0])), null);

  // 完全不相干的字节。
  assert.equal(
    sniffImageMime(base64Of([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])),
    null
  );

  // 过短的内容不足以判定。
  assert.equal(sniffImageMime(""), null);
  assert.equal(sniffImageMime("AAAA"), null);

  // 含非法 base64 字符时不应抛错。
  assert.equal(sniffImageMime("!!!!not-base64!!!!"), null);
});

test("图片格式嗅探：base64 中的换行与空白不影响判定", () => {
  const png = base64Of([...PNG_MAGIC, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const wrapped = `${png.slice(0, 8)}\n${png.slice(8)}`;
  assert.equal(sniffImageMime(wrapped), "image/png");
});

/**
 * resolveImageMime 决定最终发给服务端的 MIME，服务端据此决定文件扩展名。
 *
 * 关键约束：**识别不出来时必须返回 null，不能退回 image/jpeg**。
 * 把 GIF/HEIC 之类的字节标成 image/jpeg，服务端会存成 `.jpg`，
 * 但内容不是 JPEG，页面上的图直接打不开，而且全程没有任何报错。
 */
test("格式判定：微信报告的 type 优先于字节嗅探", () => {
  // 微信说 png，即使字节看起来像别的（此处故意给 JPEG 字节）。
  const jpegBytes = base64Of([...JPEG_MAGIC, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(resolveImageMime("png", jpegBytes), "image/png");

  // 大小写与 jpg/jpeg 两种写法都要接受。
  const pngBytes = base64Of([...PNG_MAGIC, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(resolveImageMime("JPEG", pngBytes), "image/jpeg");
  assert.equal(resolveImageMime("jpg", pngBytes), "image/jpeg");
  assert.equal(resolveImageMime("WEBP", pngBytes), "image/webp");
});

test("格式判定：微信给不出结果时退回字节嗅探", () => {
  const pngBytes = base64Of([...PNG_MAGIC, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const jpegBytes = base64Of([...JPEG_MAGIC, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

  for (const unknown of [undefined, null, "", "unknown", "heic", "gif"]) {
    assert.equal(
      resolveImageMime(unknown, pngBytes),
      "image/png",
      `type=${JSON.stringify(unknown)} 时应按字节判断出 PNG`
    );
    assert.equal(
      resolveImageMime(unknown, jpegBytes),
      "image/jpeg",
      `type=${JSON.stringify(unknown)} 时应按字节判断出 JPEG`
    );
  }
});

test("格式判定：完全识别不出来时返回 null，不伪装成 JPEG", () => {
  // GIF：服务端不接受，且不是 JPEG。
  const gif = base64Of([...GIF_MAGIC, 0x39, 0x61, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(
    resolveImageMime(undefined, gif),
    null,
    "GIF 不能被当成 JPEG，否则会存成打不开的 .jpg"
  );
  assert.equal(resolveImageMime("gif", gif), null);

  // HEIC 常见的 ftyp box 开头（....ftypheic）。
  const heic = base64Of([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
    0x68, 0x65, 0x69, 0x63, 0x00, 0x00, 0x00, 0x00
  ]);
  assert.equal(
    resolveImageMime(undefined, heic),
    null,
    "HEIC 不能被当成 JPEG"
  );

  // 垃圾输入。
  assert.equal(resolveImageMime(undefined, "!!!!not-base64!!!!"), null);
  assert.equal(resolveImageMime(undefined, ""), null);
});

test("格式判定：微信报的类型与其字节矛盾时以报告为准（含已知风险）", () => {
  // 这是有意的取舍：getImageInfo 是最可靠的来源，通常它不会乱报。
  // 记录该行为，避免以后误以为这里做过字节校验。
  const gif = base64Of([...GIF_MAGIC, 0x39, 0x61, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(resolveImageMime("png", gif), "image/png");
});

