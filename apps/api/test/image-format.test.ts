import assert from "node:assert/strict";
import test from "node:test";
import { sniffImageMime } from "../../miniapp/miniprogram/utils/image-format.js";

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
