import { sniffImageMime, type ImageMime } from "./image-format";

export type ImageSource = "album" | "camera";

function chooseImages(count: number, source: ImageSource): Promise<string[]> {
  return new Promise((resolve, reject) => {
    wx.chooseMedia({
      count,
      mediaType: ["image"],
      sourceType: [source],
      sizeType: ["compressed"],
      success(result) {
        resolve(result.tempFiles.map((file) => file.tempFilePath));
      },
      fail(error) {
        if (error.errMsg.includes("cancel")) {
          resolve([]);
          return;
        }
        reject(new Error("没有取得图片，请检查相册或相机权限"));
      }
    });
  });
}

function compressImage(path: string): Promise<string> {
  return new Promise((resolve) => {
    wx.compressImage({
      src: path,
      quality: 65,
      success(result) {
        resolve(result.tempFilePath);
      },
      fail() {
        resolve(path);
      }
    });
  });
}

function readAsBase64(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().readFile({
      filePath: path,
      encoding: "base64",
      success(result) {
        resolve(String(result.data));
      },
      fail() {
        reject(new Error("无法读取这张图片"));
      }
    });
  });
}

/**
 * 取得图片的真实格式。
 *
 * `wx.chooseMedia` / `wx.compressImage` 返回的临时路径（如 `http://tmp/...`、
 * `wxfile://...`）通常没有扩展名，靠后缀判断会把所有图片都当成 JPEG。
 * `wx.getImageInfo` 的 `type` 字段是首选来源；它给不出结果时再按真实字节嗅探，
 * 避免把 PNG 字节声明成 `image/jpeg` 而让服务端存成 `.jpg`。
 */
function detectMimeType(
  path: string,
  base64: string
): Promise<ImageMime> {
  return new Promise((resolve) => {
    wx.getImageInfo({
      src: path,
      success(result) {
        const type = String(result.type ?? "").toLowerCase();
        if (type === "png") {
          resolve("image/png");
        } else if (type === "webp") {
          resolve("image/webp");
        } else if (type === "jpg" || type === "jpeg") {
          resolve("image/jpeg");
        } else {
          resolve(sniffImageMime(base64) ?? "image/jpeg");
        }
      },
      fail() {
        resolve(sniffImageMime(base64) ?? "image/jpeg");
      }
    });
  });
}

export function pickImages(
  count: number,
  source: ImageSource
): Promise<string[]> {
  return chooseImages(count, source);
}

export async function prepareImageDataUrl(path: string): Promise<string> {
  const compressedPath = await compressImage(path);
  const base64 = await readAsBase64(compressedPath);
  const mime = await detectMimeType(compressedPath, base64);

  const estimatedBytes = Math.ceil((base64.length * 3) / 4);
  if (estimatedBytes > 1_500_000) {
    throw new Error("图片压缩后仍超过 1.5 MB，请换一张图片");
  }

  return `data:${mime};base64,${base64}`;
}
