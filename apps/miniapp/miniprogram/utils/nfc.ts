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
      records: Array<{ id: ArrayBuffer; type: ArrayBuffer; payload: ArrayBuffer }>;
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

function chineseError(error: unknown, mode: NfcMode): Error {
  if (error instanceof NfcUserError) {
    return error;
  }
  const { code, message } = errorDetails(error);
  const normalized = message.toLowerCase();
  if (
    code === 13001 ||
    /nfc.*(not open|not enabled|disabled|closed|turn off)/.test(normalized) ||
    /未开启|已关闭|开关.*关闭/.test(message)
  ) {
    return userError("NFC 未开启，请在系统设置中开启 NFC 后重试。");
  }
  if (
    code === 13000 ||
    /not support|unsupported|not available|不支持/.test(normalized)
  ) {
    return userError("当前设备或微信版本不支持所需 NFC 功能。");
  }
  if (/timeout|timed out|超时/.test(normalized)) {
    return userError("NFC 操作超时，请将标签贴近手机后重试。");
  }
  if (/connect|连接/.test(normalized)) {
    return userError("连接 NFC 标签失败，请保持标签贴近手机后重试。");
  }
  if (/write|写入/.test(normalized)) {
    return userError("写入 NFC 标签失败，请保持标签贴近手机后重试。");
  }
  return userError(mode === "write" ? "NFC 写入失败，请重试。" : "NFC 读取失败，请重试。");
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

function writeMessage(
  ndef: NdefLike,
  records: Array<{ id: ArrayBuffer; type: ArrayBuffer; payload: ArrayBuffer }>
): Promise<void> {
  if (typeof ndef.writeNdefMessage !== "function") {
    return Promise.reject(userError("当前设备不支持写入 NDEF，请改用 Android 或 Harmony 手机。"));
  }
  return new Promise<void>((resolve, reject) => {
    try {
      ndef.writeNdefMessage?.({ records, success: resolve, fail: reject });
    } catch (error) {
      reject(error);
    }
  });
}

/** 写入 URI + AAR；已有不同 URI 时拒绝覆盖，同 URI 可以安全重写。 */
export async function writeNfcTag(
  payload: NfcWritePayload,
  options?: { timeoutMs?: number }
): Promise<void> {
  const records = buildNdefRecords(payload);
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
    await writeMessage(context.ndef, records);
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
