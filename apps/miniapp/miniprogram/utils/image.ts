import {
  resolveImageMime,
  type ImageMime
} from "./image-format";
import { describeChooseMediaFailure } from "./request-failure";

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
        const message = describeChooseMediaFailure(error?.errMsg);
        // null 表示用户主动取消，属于正常操作，resolve 空数组即可。
        if (message === null) {
          resolve([]);
          return;
        }
        reject(new Error(message));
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
 * 取得图片的真实格式；识别不出来时返回 null。
 *
 * `wx.chooseMedia` / `wx.compressImage` 返回的临时路径（如 `http://tmp/...`、
 * `wxfile://...`）通常没有扩展名，靠后缀判断会把所有图片都当成 JPEG。
 * `wx.getImageInfo` 的 `type` 字段是首选来源；它给不出结果时再按真实字节嗅探，
 * 避免把 PNG 字节声明成 `image/jpeg` 而让服务端存成 `.jpg`。
 *
 * 两者都识别不出来时不猜格式，交由调用方明确拒绝这张图片——把不认识的格式
 * 当成 JPEG 上传，只会在页面上留下一张打不开的图，而且全程没有报错。
 */
function detectMimeType(
  path: string,
  base64: string
): Promise<ImageMime | null> {
  return new Promise((resolve) => {
    wx.getImageInfo({
      src: path,
      success(result) {
        resolve(resolveImageMime(result.type, base64));
      },
      fail() {
        resolve(resolveImageMime(null, base64));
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

/** 压缩并读出 base64 与真实格式，两条上传路径共用。 */
async function compressAndRead(
  path: string
): Promise<{ compressedPath: string; base64: string; mime: ImageMime | null }> {
  const compressedPath = await compressImage(path);
  const base64 = await readAsBase64(compressedPath);
  const mime = await detectMimeType(compressedPath, base64);
  return { compressedPath, base64, mime };
}

/**
 * 压缩一张本地图片，返回压缩后的临时路径与真实格式。
 *
 * 云托管模式下图片由小程序直传对象存储、不经过后端，格式校验与体积限制
 * 只能在客户端做。返回压缩后的路径是为了让上传用的就是被校验过的那份文件，
 * 避免「校验了一张、上传了另一张」。
 */
export async function prepareImageFile(path: string): Promise<{
  filePath: string;
  mime: ImageMime | null;
}> {
  const { compressedPath, mime } = await compressAndRead(path);
  return { filePath: compressedPath, mime };
}

export async function prepareImageDataUrl(path: string): Promise<string> {
  const { base64, mime } = await compressAndRead(path);

  if (!mime) {
    // 不猜格式：把它当 JPEG 上传只会得到一张打不开的图片，且全程无报错。
    throw new Error("无法识别这张图片的格式，请换一张 JPG、PNG 或 WebP 图片");
  }

  const estimatedBytes = Math.ceil((base64.length * 3) / 4);
  if (estimatedBytes > 1_500_000) {
    throw new Error("图片压缩后仍超过 1.5 MB，请换一张图片");
  }

  return `data:${mime};base64,${base64}`;
}
