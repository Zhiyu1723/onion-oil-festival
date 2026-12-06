/**
 * “宝贝回家”NFC 标签的 NDEF 编解码与微信 NFC Adapter 封装。
 *
 * writeNdefMessage 的 records 只描述 id/type/payload，TNF 由微信根据 record
 * 类型生成，这里不手工拼接 NDEF 头。Android AAR 使用官方约定的
 * android.com:pkg / com.tencent.mm；AAR 在真实 Android 微信上的识别行为仍需
 * 真机核验，单元测试只能证明字节内容正确，不能代替真机验证。
 */

const URI_RECORD_TYPE = 0x55;
const AAR_RECORD_TYPE = "android.com:pkg";
const DEFAULT_TIMEOUT_MS = 15_000;

/** NDEF URI prefix code：0 表示完整 URI，1～4 是常见 HTTP/HTTPS 前缀。 */
const URI_PREFIXES = [
  "",
  "http://www.",
  "https://www.",
  "http://",
  "https://"
] as const;

export interface NfcWritePayload {
  scheme: string;
  aarPackage: string;
}

interface UnknownRecord {
  type?: unknown;
  payload?: unknown;
  records?: unknown;
  messages?: unknown;
}

interface CallbackOptions {
  success?: () => void;
  fail?: (error: unknown) => void;
}

interface NdefLike {
  connect?: (options: CallbackOptions) => void;
  close: (options?: CallbackOptions) => void;
  writeNdefMessage?: (
    options: CallbackOptions & {
      /** 原始 NDEF 记录；TNF 由微信决定，因此这条路径在真机上需要实测。 */
      records?: Array<{ id: ArrayBuffer; type: ArrayBuffer; payload: ArrayBuffer }>;
      /** 让微信自己生成标准 URI 记录，避免原始 type 字节被平台拒绝。 */
      uris?: string[];
    }
  ) => void;
}

interface NfcAdapterLike {
  onDiscovered: (listener: (result: unknown) => void) => void;
  offDiscovered: (listener: (result: unknown) => void) => void;
  startDiscovery: (options: CallbackOptions) => void;
  stopDiscovery: (options?: CallbackOptions) => void;
  getNdef: () => unknown;
}

interface WxRuntime {
  getNFCAdapter?: () => unknown;
  getSystemInfoSync?: () => { platform?: unknown; system?: unknown };
}

type NfcMode = "read" | "write";

class NfcUserError extends Error {}

function userError(message: string): NfcUserError {
  return new NfcUserError(message);
}

/** ASCII 用于 AAR 的 type/package；包名出现非 ASCII 时不应悄悄写入坏数据。 */
function encodeAscii(text: string): ArrayBuffer {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code > 0x7f) {
      throw userError("NFC 的 Android 包名只能包含 ASCII 字符。");
    }
    bytes[index] = code;
  }
  return bytes.buffer;
}

/** 小程序 ES2020 运行环境不依赖 TextEncoder，手工生成标准 UTF-8。 */
function encodeUtf8(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    let codePoint = text.charCodeAt(index);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff) {
      const low = text.charCodeAt(index + 1);
      if (!(low >= 0xdc00 && low <= 0xdfff)) {
        throw userError("NFC 链接包含无效字符，无法编码。");
      }
      codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (low - 0xdc00);
      index += 1;
    } else if (codePoint >= 0xdc00 && codePoint <= 0xdfff) {
      throw userError("NFC 链接包含无效字符，无法编码。");
    }

    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    }
  }
  return new Uint8Array(bytes);
}

/**
 * 只生成微信官方要求的 URI Record 与 Android AAR 两条记录。
 * URI payload 的首字节是 URI code；code 0 后紧跟完整 scheme 的 UTF-8 字节。
 */
export function buildNdefRecords(
  payload: NfcWritePayload
): Array<{ id: ArrayBuffer; type: ArrayBuffer; payload: ArrayBuffer }> {
  const schemeBytes = encodeUtf8(payload.scheme);
  const uriPayload = new Uint8Array(schemeBytes.byteLength + 1);
  uriPayload[0] = 0x00;
  uriPayload.set(schemeBytes, 1);

  return [
    {
      id: new ArrayBuffer(0),
      type: new Uint8Array([URI_RECORD_TYPE]).buffer,
      payload: uriPayload.buffer
    },
    {
      id: new ArrayBuffer(0),
      type: encodeAscii(AAR_RECORD_TYPE),
      payload: encodeAscii(payload.aarPackage)
    }
  ];
}

/**
 * 估算写进标签的 NDEF 报文总字节数（含 TLV 与终止符）。
 *
 * 为什么需要它：NTAG213 这类最常见的圆形贴纸**只有 137 字节**可用，
 * 而「微信 NFC Scheme + AAR」两条记录很容易接近甚至超过这个数。
 * 超出容量时平台只回一句含糊的写入失败，因此把字节数显示出来，
 * 让「标签太小」这个原因可以被直接验证，而不是靠猜。
 *
 * 计算按 NDEF 规范：短记录（payload ≤ 255）用 1 字节长度，否则 4 字节；
 * 记录间不共享字节。ID 为空时不写 ID 长度字段（IL 位为 0）。
 */
export function estimateNdefMessageBytes(payload: NfcWritePayload): number {
  const records = buildNdefRecords(payload);
  let message = 0;
  for (const record of records) {
    const typeLength = record.type.byteLength;
    const payloadLength = record.payload.byteLength;
    const idLength = record.id.byteLength;
    const shortRecord = payloadLength <= 0xff;
    message += 1 + 1 + (shortRecord ? 1 : 4);
    if (idLength > 0) {
      message += 1;
    }
    message += typeLength + idLength + payloadLength;
  }
  const lengthField = message < 0xff ? 1 : 3;
  return message + 1 + lengthField + 1;
}

/** NTAG213（NFC Type 2 贴纸）的 NDEF 可用容量，用于给出可核对的容量提示。 */
export const NTAG213_CAPACITY_BYTES = 137;

function asBytes(value: unknown): Uint8Array | null {
  try {
    if (value instanceof ArrayBuffer) {
      return new Uint8Array(value);
    }
    if (ArrayBuffer.isView(value)) {
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }
  } catch {
    // 例如已 detach 的 ArrayBuffer：按坏记录忽略。
  }
  return null;
}

/** 展开 records 数组，也兼容 { records: [...] } 和完整 { messages: [...] }。 */
function flattenRecords(input: unknown): UnknownRecord[] {
  const result: UnknownRecord[] = [];
  const pending: unknown[] = [input];
  const seen = new Set<object>();

  while (pending.length > 0) {
    const current = pending.pop();
    if (current === null || typeof current !== "object" || seen.has(current)) {
      continue;
    }
    seen.add(current);

    if (Array.isArray(current)) {
      // 栈会反转顺序，所以倒序压栈，保持标签内记录的原始顺序。
      for (let index = current.length - 1; index >= 0; index -= 1) {
        pending.push(current[index]);
      }
      continue;
    }

    const record = current as UnknownRecord;
    if (Array.isArray(record.records)) {
      pending.push(record.records);
    }
    if (Array.isArray(record.messages)) {
      pending.push(record.messages);
    }
    if ("type" in record && "payload" in record) {
      result.push(record);
    }
  }
  return result;
}

/** 严格解码 UTF-8，拒绝截断、过长编码、代理区与超出 Unicode 范围的数据。 */
function decodeUtf8(bytes: Uint8Array): string | null {
  let text = "";
  let index = 0;

  while (index < bytes.byteLength) {
    const first = bytes[index];
    if (first === undefined) {
      return null;
    }
    if (first <= 0x7f) {
      text += String.fromCharCode(first);
      index += 1;
      continue;
    }

    let codePoint: number;
    let continuationCount: number;
    let minimum: number;
    if (first >= 0xc2 && first <= 0xdf) {
      codePoint = first & 0x1f;
      continuationCount = 1;
      minimum = 0x80;
    } else if (first >= 0xe0 && first <= 0xef) {
      codePoint = first & 0x0f;
      continuationCount = 2;
      minimum = 0x800;
    } else if (first >= 0xf0 && first <= 0xf4) {
      codePoint = first & 0x07;
      continuationCount = 3;
      minimum = 0x10000;
    } else {
      return null;
    }

    if (index + continuationCount >= bytes.byteLength) {
      return null;
    }
    for (let offset = 1; offset <= continuationCount; offset += 1) {
      const next = bytes[index + offset];
      if (next === undefined || (next & 0xc0) !== 0x80) {
        return null;
      }
      codePoint = (codePoint << 6) | (next & 0x3f);
    }
    if (
      codePoint < minimum ||
      codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
      return null;
    }

    text += String.fromCodePoint(codePoint);
    index += continuationCount + 1;
  }
  return text;
}

function decodeUriRecord(record: UnknownRecord): string | null {
  try {
    const type = asBytes(record.type);
    if (type === null || type.byteLength !== 1 || type[0] !== URI_RECORD_TYPE) {
      return null;
    }
    const payload = asBytes(record.payload);
    if (payload === null || payload.byteLength < 1) {
      return null;
    }
    const code = payload[0];
    if (code === undefined || code >= URI_PREFIXES.length) {
      return null;
    }
    const suffix = decodeUtf8(payload.subarray(1));
    if (suffix === null || suffix.length === 0) {
      return null;
    }
    return `${URI_PREFIXES[code]}${suffix}`;
  } catch {
    return null;
  }
}

/** 内部保留所有合法 URI，供写入前识别 http 等“不同 scheme”，避免误覆盖。 */
function readNdefUris(messages: unknown): string[] {
  const uris: string[] = [];
  for (const record of flattenRecords(messages)) {
    const uri = decodeUriRecord(record);
    if (uri !== null) {
      uris.push(uri);
    }
  }
  return uris;
}

/**
 * 从 onDiscovered 的 messages（或嵌套 records）读取首个可用 scheme。
 * AAR、非 Well-known URI、未知前缀、坏 UTF-8 和非目标协议均会被忽略。
 */
export function readNdefScheme(messages: unknown): string | null {
  try {
    for (const uri of readNdefUris(messages)) {
      if (uri.startsWith("weixin://") || uri.startsWith("https://")) {
        return uri;
      }
    }
  } catch {
    // unknown 可能来自异常宿主对象；读取工具对坏数据保持全失败安全。
  }
  return null;
}

function getWxRuntime(): WxRuntime | null {
  const candidate = (globalThis as { wx?: unknown }).wx;
  if (candidate === null || typeof candidate !== "object") {
    return null;
  }
  return candidate as WxRuntime;
}

function supportMessage(mode: NfcMode): string | null {
  const runtime = getWxRuntime();
  if (runtime === null || typeof runtime.getNFCAdapter !== "function") {
    return "当前微信或设备不支持 NFC，请使用支持 NFC 的手机微信。";
  }

  let info: { platform?: unknown; system?: unknown } | undefined;
  if (typeof runtime.getSystemInfoSync === "function") {
    try {
      info = runtime.getSystemInfoSync();
    } catch {
      info = undefined;
    }
  }
  const platform = typeof info?.platform === "string" ? info.platform.toLowerCase() : "";
  const system = typeof info?.system === "string" ? info.system.toLowerCase() : "";

  if (platform === "devtools") {
    return "微信开发者工具无法模拟 NFC，请在支持 NFC 的手机微信上使用。";
  }
  if (platform === "ios" || system.includes("ios")) {
    return mode === "write"
      ? "iPhone 可使用系统“碰一碰”读取标签，但小程序不支持写入 NDEF；请改用 Android 或 Harmony 手机写入。"
      : null;
  }
  if (["windows", "mac", "ohos_pc"].includes(platform)) {
    return "当前平台不支持手机 NFC，请使用支持 NFC 的 Android 或 Harmony 手机。";
  }
  return null;
}

/**
 * 写入入口的同步环境提示；Android/Harmony 且存在 NFC Adapter 时返回 null。
 * iPhone 返回的是“系统可读、不可由本工具写入”的提示，不代表读取 API 被禁用。
 */
export function nfcSupportMessage(): string | null {
  return supportMessage("write");
}

function errorDetails(error: unknown): { code?: number; message: string } {
  if (error === null || typeof error !== "object") {
    return { message: typeof error === "string" ? error : "" };
  }
  const value = error as { errCode?: unknown; errMsg?: unknown; message?: unknown };
  const rawCode = value.errCode;
  const code =
    typeof rawCode === "number"
      ? rawCode
      : typeof rawCode === "string" && rawCode.trim() !== ""
        ? Number(rawCode)
        : undefined;
  const message =
    typeof value.errMsg === "string"
      ? value.errMsg
      : typeof value.message === "string"
        ? value.message
        : "";
  return { code: Number.isFinite(code) ? code : undefined, message };
}

/**
 * 官方 NFC 错误码 → 可执行的中文说明。
 *
 * 之前这里只按 errMsg 里的关键词猜，而微信的错误串**总是以 API 名开头**，
 * 例如 `writeNdefMessage:fail invalid parameter`。「write」这个关键词因此
 * 恒为真，所有写入失败都被显示成同一句「请保持标签贴近手机」——
 * 真正的 errCode（13011 参数无效 / 13012 解析失败 / 13024 技术不支持…）
 * 被完全吞掉，用户和开发者都看不出原因。所以现在先按 errCode 判定。
 */
const NFC_ERROR_MESSAGES: Record<number, string> = {
  13000: "当前设备或微信版本不支持 NFC。",
  13001: "NFC 未开启，请在系统设置中开启 NFC 后重试。",
  13010: "NFC 读写遇到未知错误，请重试。",
  13011: "NFC 参数无效，写入内容被系统拒绝。",
  13012: "NDEF 内容被系统拒绝（解析失败）。",
  13013: "没有扫描到 NFC 标签，请重新贴卡。",
  13014: "该标签的射频技术不受支持。",
  13015: "无法从标签上获取所需技术。",
  13016: "连接 NFC 标签失败。",
  13017: "系统内部错误，常见原因是标签离开感应区或标签容量不足。",
  13018: "NFC 扫描尚未开始，请重新读取标签。",
  13019: "NFC 权限未授权，请在系统设置中允许微信使用 NFC。",
  13021: "NFC 扫描已经开始，请稍后重试。",
  13022: "标签已经连接，请重新贴卡后重试。",
  13023: "标签尚未连接，请重新贴卡后重试。",
  13024: "当前标签技术不支持该操作，请更换 NDEF 标签。"
};

/** 去掉 `writeNdefMessage:fail` / `startDiscovery:fail` 这类 API 名前缀。 */
function stripApiPrefix(message: string): string {
  return message.replace(/^[A-Za-z]+(?:[.\w]+)?\s*:\s*fail\s*/i, "").trim();
}

/**
 * 把错误码与原始错误串附在中文提示后面。
 *
 * 光有一句「请保持标签贴近手机」无法定位问题；带上 13011/13012 这类码之后，
 * 一张截图就能区分「内容被拒」和「贴卡不稳」。
 */
function withDiagnostics(text: string, code?: number, raw?: string): string {
  const notes: string[] = [];
  if (code !== undefined) {
    notes.push(`错误码 ${code}`);
  }
  const trimmed = (raw ?? "").trim().replace(/\s+/g, " ");
  if (trimmed.length > 0) {
    notes.push(trimmed.length > 90 ? `${trimmed.slice(0, 90)}…` : trimmed);
  }
  return notes.length === 0 ? text : `${text}（${notes.join("；")}）`;
}

function chineseError(error: unknown, mode: NfcMode): Error {
  if (error instanceof NfcUserError) {
    return error;
  }
  const { code, message } = errorDetails(error);
  const prefix = mode === "write" ? "写入 NFC 标签失败" : "读取 NFC 标签失败";

  if (code !== undefined && NFC_ERROR_MESSAGES[code] !== undefined) {
    return userError(
      withDiagnostics(`${prefix}：${NFC_ERROR_MESSAGES[code]}`, code, message)
    );
  }

  // 平台没给错误码时退回关键词判断，但只在**去掉 API 名前缀之后**判断，
  // 否则 `writeNdefMessage:fail` 会让「write」恒为真。
  const reason = stripApiPrefix(message);
  const normalized = reason.toLowerCase();
  const text =
    /timeout|timed out|超时/.test(normalized)
      ? "NFC 操作超时，请将标签贴近手机后重试。"
      : /connect|连接/.test(normalized)
        ? "连接 NFC 标签失败，请保持标签贴近手机后重试。"
        : /not support|unsupported|不支持/.test(normalized)
          ? "当前设备或微信版本不支持所需 NFC 功能。"
          : /memory|space|size|容量|空间/.test(normalized)
            ? "标签容量不足，这条数据写不进去。"
            : mode === "write"
              ? "写入 NFC 标签失败，请保持标签贴近手机后重试。"
              : "读取 NFC 标签失败，请保持标签贴近手机后重试。";

  // 没有任何可读原因时，原始 errMsg 至少能证明「确实调用了平台接口」。
  return userError(withDiagnostics(text, code, message.length > 0 ? message : undefined));
}

function isAdapter(value: unknown): value is NfcAdapterLike {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const adapter = value as Partial<NfcAdapterLike>;
  return (
    typeof adapter.onDiscovered === "function" &&
    typeof adapter.offDiscovered === "function" &&
    typeof adapter.startDiscovery === "function" &&
    typeof adapter.stopDiscovery === "function" &&
    typeof adapter.getNdef === "function"
  );
}

function isNdef(value: unknown): value is NdefLike {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as Partial<NdefLike>).close === "function"
  );
}

function getAdapter(mode: NfcMode): NfcAdapterLike {
  const message = supportMessage(mode);
  if (message !== null) {
    throw userError(message);
  }
  const runtime = getWxRuntime();
  if (runtime?.getNFCAdapter === undefined) {
    throw userError("当前微信或设备不支持 NFC。");
  }
  let adapter: unknown;
  try {
    adapter = runtime.getNFCAdapter();
  } catch (error) {
    throw chineseError(error, mode);
  }
  if (!isAdapter(adapter)) {
    throw userError("当前设备或微信版本不支持 NFC。");
  }
  return adapter;
}

function normalizeTimeout(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return DEFAULT_TIMEOUT_MS;
  }
  return Math.max(1, Math.floor(timeoutMs));
}

function getMessages(discovery: unknown): unknown {
  if (discovery === null || typeof discovery !== "object") {
    return null;
  }
  return (discovery as { messages?: unknown }).messages ?? null;
}

interface DiscoveryContext {
  discovery: unknown;
  ndef: NdefLike;
  isActive: () => boolean;
}

/** 共用发现/超时/清理状态机，handler 负责读取或连接后写入。 */
function discoverNfc<T>(
  mode: NfcMode,
  timeoutMs: number | undefined,
  handler: (context: DiscoveryContext) => Promise<T>
): Promise<T> {
  let adapter: NfcAdapterLike;
  try {
    adapter = getAdapter(mode);
  } catch (error) {
    return Promise.reject(chineseError(error, mode));
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let handling = false;
    let ndef: NdefLike | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const clearTimer = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };

    const ignoreCallback = (): void => undefined;

    const cleanup = (): void => {
      // 清理必须 best-effort：任何宿主清理错误都不能覆盖原读取/写入结果。
      try {
        adapter.offDiscovered(onDiscovered);
      } catch {
        // 忽略旧基础库的解绑异常。
      }
      try {
        adapter.stopDiscovery({ fail: ignoreCallback });
      } catch {
        // 忽略已经停止或 NFC 被用户关闭导致的异常。
      }
      if (ndef !== undefined) {
        try {
          ndef.close({ fail: ignoreCallback });
        } catch {
          // 忽略未连接/标签已离场导致的关闭异常。
        }
      }
    };

    const resolveOnce = (value: T): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimer();
      cleanup();
      resolve(value);
    };

    const rejectOnce = (error: unknown): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimer();
      cleanup();
      reject(chineseError(error, mode));
    };

    function onDiscovered(discovery: unknown): void {
      if (settled || handling) {
        return;
      }
      handling = true;
      try {
        const candidate = adapter.getNdef();
        if (!isNdef(candidate)) {
          throw userError("当前微信版本不支持 NDEF 标签。");
        }
        ndef = candidate;
      } catch (error) {
        rejectOnce(error);
        return;
      }

      void handler({
        discovery,
        ndef,
        isActive: () => !settled
      }).then(resolveOnce, rejectOnce);
    }

    timer = setTimeout(
      () =>
        rejectOnce(
          userError(
            mode === "write"
              ? "NFC 写入超时，请将标签贴近手机后重试。"
              : "NFC 读取超时，请将标签贴近手机后重试。"
          )
        ),
      normalizeTimeout(timeoutMs)
    );

    try {
      // 必须先监听再 startDiscovery，否则同步/极快发现事件可能丢失。
      adapter.onDiscovered(onDiscovered);
      adapter.startDiscovery({ fail: rejectOnce });
    } catch (error) {
      rejectOnce(error);
    }
  });
}

function connectNdef(ndef: NdefLike): Promise<void> {
  if (typeof ndef.connect !== "function") {
    return Promise.reject(userError("当前微信版本不支持连接 NDEF 标签。"));
  }
  return new Promise<void>((resolve, reject) => {
    try {
      ndef.connect?.({ success: resolve, fail: reject });
    } catch (error) {
      reject(error);
    }
  });
}

interface WriteAttemptOptions {
  records?: Array<{ id: ArrayBuffer; type: ArrayBuffer; payload: ArrayBuffer }>;
  uris?: string[];
}

function writeMessage(ndef: NdefLike, options: WriteAttemptOptions): Promise<void> {
  if (typeof ndef.writeNdefMessage !== "function") {
    return Promise.reject(userError("当前设备不支持写入 NDEF，请改用 Android 或 Harmony 手机。"));
  }
  return new Promise<void>((resolve, reject) => {
    try {
      ndef.writeNdefMessage?.({ ...options, success: resolve, fail: reject });
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * 写入方式。第一条是官方文档的原始记录写法；只有平台明确拒绝内容时才降级到
 * 让微信自己生成 URI 记录，避免因为原始 type 字节不被接受而永远写不进去。
 */
function buildWriteAttempts(
  payload: NfcWritePayload,
  records: Array<{ id: ArrayBuffer; type: ArrayBuffer; payload: ArrayBuffer }>
): WriteAttemptOptions[] {
  return [
    { records },
    { records: [records[1] as (typeof records)[number]], uris: [payload.scheme] }
  ];
}

/** 平台拒绝「内容本身」而非「贴卡时机」时，才值得换一种记录写法重试。 */
function shouldRetryWithUriRecord(details: { code?: number; message: string }): boolean {
  if (details.code === 13011 || details.code === 13012 || details.code === 13024) {
    return true;
  }
  return /parameter|parse|invalid|not support|unsupported/.test(
    stripApiPrefix(details.message).toLowerCase()
  );
}

/**
 * 组装写入失败提示。
 *
 * - 带错误码与原始 errMsg：一张截图就能区分「内容被拒」「技术不支持」「贴卡不稳」；
 * - 数据超过 NTAG213 的 137 字节时直接点名容量，这是最常见也最容易验证的原因。
 */
function writeFailure(
  details: { code?: number; message: string },
  attempts: number,
  sizeBytes: number
): Error {
  const mapped = chineseError(
    { errCode: details.code, errMsg: details.message },
    "write"
  ).message;
  const notes: string[] = [`本条数据约 ${sizeBytes} 字节`];
  if (attempts > 1) {
    notes.push(`已尝试 ${attempts} 种记录写法均被拒绝`);
  }
  if (sizeBytes > NTAG213_CAPACITY_BYTES) {
    notes.push(
      `超过 NTAG213 的 ${NTAG213_CAPACITY_BYTES} 字节可用容量，请改用 NTAG215/216`
    );
  }
  return userError(`${mapped}（${notes.join("；")}）`);
}

/** 写入 URI + AAR；已有不同 URI 时拒绝覆盖，同 URI 可以安全重写。 */
export async function writeNfcTag(
  payload: NfcWritePayload,
  options?: { timeoutMs?: number }
): Promise<void> {
  const records = buildNdefRecords(payload);
  const sizeBytes = estimateNdefMessageBytes(payload);
  await discoverNfc<void>("write", options?.timeoutMs, async (context) => {
    const existingUris = readNdefUris(getMessages(context.discovery));
    if (existingUris.some((uri) => uri !== payload.scheme)) {
      throw userError("该 NFC 标签已绑定其他链接，为保护原数据，已取消覆盖。");
    }

    if (!context.isActive()) {
      throw userError("NFC 操作已结束。");
    }
    await connectNdef(context.ndef);
    // 超时后迟到的 connect.success 绝不能继续触发写入。
    if (!context.isActive()) {
      throw userError("NFC 操作已结束。");
    }

    const attempts = buildWriteAttempts(payload, records);
    let lastError: { code?: number; message: string } | undefined;
    for (const [index, attempt] of attempts.entries()) {
      if (!context.isActive()) {
        throw userError("NFC 操作已结束。");
      }
      try {
        await writeMessage(context.ndef, attempt);
        return;
      } catch (error) {
        lastError = errorDetails(error);
        const isLast = index === attempts.length - 1;
        // 「贴卡不稳」类错误换写法没用，立刻失败并保留原始原因。
        if (isLast || !shouldRetryWithUriRecord(lastError)) {
          throw writeFailure(lastError, index + 1, sizeBytes);
        }
      }
    }
    throw writeFailure(lastError ?? { message: "" }, attempts.length, sizeBytes);
  });
}

/** 发现标签后直接读取 messages，找到目标 scheme 即返回并清理资源。 */
export async function scanNfcTag(options?: { timeoutMs?: number }): Promise<string> {
  return discoverNfc<string>("read", options?.timeoutMs, async (context) => {
    const scheme = readNdefScheme(getMessages(context.discovery));
    if (scheme === null) {
      throw userError("未在 NFC 标签中找到有效的 weixin:// 或 https:// 链接。");
    }
    return scheme;
  });
}
