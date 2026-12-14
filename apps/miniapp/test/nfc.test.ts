import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  buildNdefRecords,
  estimateNdefMessageBytes,
  hasTagContent,
  nfcSupportMessage,
  NTAG213_CAPACITY_BYTES,
  parseTagText,
  readNdefScheme,
  readNdefTagContent,
  readNdefTextRecord,
  scanNfcTag,
  tagTokenToUri,
  writeNfcTag,
  type NfcWritePayload
} from "../miniprogram/utils/nfc.js";

interface NdefRecord {
  id: ArrayBuffer;
  type: ArrayBuffer;
  payload: ArrayBuffer;
}

interface CallbackOptions {
  success?: () => void;
  fail?: (error: unknown) => void;
}

interface FakeOptions {
  platform?: string;
  discoveries?: unknown[];
  autoDiscover?: boolean;
  startError?: unknown;
  connectError?: unknown;
  writeError?: unknown;
  /** 只让第一次写入尝试失败，用于验证「内容被拒 → 换写法重试」。 */
  failFirstWrite?: unknown;
  delayConnect?: boolean;
  duplicateWriteCallbacks?: boolean;
}

const globalWithWx = globalThis as { wx?: unknown };
const originalWx = globalWithWx.wx;

afterEach(() => {
  if (originalWx === undefined) {
    delete globalWithWx.wx;
  } else {
    globalWithWx.wx = originalWx;
  }
});

function ascii(text: string): number[] {
  return Array.from(text, (character) => character.charCodeAt(0));
}

function bytes(buffer: ArrayBuffer): number[] {
  return Array.from(new Uint8Array(buffer));
}

function buffer(values: number[]): ArrayBuffer {
  return new Uint8Array(values).buffer;
}

function uriRecord(uriSuffix: string, code = 0): NdefRecord {
  return {
    id: new ArrayBuffer(0),
    type: buffer([0x55]),
    payload: buffer([code, ...ascii(uriSuffix)])
  };
}

/**
 * 构造一条 NDEF Text 记录。
 *
 * payload 格式：[状态字节][语言码长度][语言码][UTF-8 文本]。
 * 状态字节与语言码长度**是同一个字节**（状态字节的 bit7 表示编码，低 6 位表示
 * 语言码长度），所以默认值就是语言码长度。`status` 只在构造**坏记录**时才传
 * （例如 0x82 = UTF-16，bit7 为 1）。
 */
function textRecord(
  text: string,
  options: { status?: number; language?: string; payloadBytes?: number[] } = {}
): NdefRecord {
  const language = options.language ?? "zh";
  const languageBytes = ascii(language);
  const status = options.status ?? languageBytes.length;
  const body = options.payloadBytes ?? Array.from(new TextEncoder().encode(text));
  return {
    id: new ArrayBuffer(0),
    type: buffer([0x54]),
    payload: buffer([status, ...languageBytes, ...body])
  };
}

/**
 * 一段合法的标签内容 —— 只有凭证，没有任何物品信息。
 *
 * 这是设计的核心：标签里只存 id，物品名称/类别/描述都在服务端。
 */
const TAG_TOKEN = `gxf_${"k".repeat(43)}`;
const TAG_TEXT = TAG_TOKEN;

/**
 * 从一条凭证 URL 里取出凭证 —— 复刻小程序读卡时的做法。
 *
 * 写入的 URL 形如 `https://gxf.invalid/t/gxf_<43位>`，凭证在最后一段。
 */
function readTokenFromUri(uri: string): string | null {
  return parseTagText(uri)?.token ?? null;
}

function aarRecord(payload = "com.tencent.mm"): NdefRecord {
  return {
    id: new ArrayBuffer(0),
    type: buffer(ascii("android.com:pkg")),
    payload: buffer(ascii(payload))
  };
}

function count(calls: string[], expected: string): number {
  return calls.filter((call) => call === expected).length;
}

/** 同步触发发现事件，专门覆盖“快速/重复回调”这一难在真机稳定复现的分支。 */
function installFakeWx(options: FakeOptions = {}) {
  const calls: string[] = [];
  const writes: NdefRecord[][] = [];
  /** 每次写入时提交给微信的 `uris`（带网址的写法，**真机验证过的首选**）。 */
  const writtenUris: string[][] = [];
  /** 每次写入时提交给微信的 `texts`（无网址的写法，退路）。 */
  const writtenTexts: string[][] = [];
  /** 每次写入实际落盘的凭证（从 texts/uris/records 里解出），解不出为 null。 */
  const writtenTokens: Array<string | null> = [];
  let listener: ((result: unknown) => void) | undefined;
  let pendingConnect: CallbackOptions | undefined;

  const ndef = {
    connect(connectOptions: CallbackOptions) {
      calls.push("connect");
      if (options.delayConnect) {
        pendingConnect = connectOptions;
      } else if (options.connectError !== undefined) {
        connectOptions.fail?.(options.connectError);
      } else {
        connectOptions.success?.();
      }
    },
    writeNdefMessage(
      writeOptions: CallbackOptions & {
        records: NdefRecord[];
        texts?: string[];
        uris?: string[];
      }
    ) {
      calls.push("writeNdefMessage");
      writes.push(writeOptions.records);
      const uris = writeOptions.uris ?? [];
      const texts = writeOptions.texts ?? [];
      writtenUris.push(uris);
      writtenTexts.push(texts);
      /*
       * 记下这次到底写了什么，用来断言"标签里的凭证就是我们给的那个"。
       *
       * 三种参数各自要读法不同：`texts` 是纯文本，`uris` 里是网址（要取出凭证），
       * `records` 是二进制。只读 `records` 会漏掉微信代写的内容。
       */
      const fromRecords = readNdefTagContent(writeOptions.records)?.token ?? null;
      const fromTexts = texts.map((text) => parseTagText(text)?.token ?? null).find(Boolean) ?? null;
      writtenTokens.push(fromTexts ?? (uris.length > 0 ? readTokenFromUri(uris[0]!) : null) ?? fromRecords);
      /*
       * `failFirstWrite`：只让**第一次**尝试失败，用于验证「内容被拒时换写法重试」。
       * 真实场景里微信对手工记录返回 13012，正是这条路径。
       */
      if (options.failFirstWrite !== undefined && writes.length === 1) {
        writeOptions.fail?.(options.failFirstWrite);
        return;
      }
      if (options.writeError !== undefined) {
        writeOptions.fail?.(options.writeError);
      } else {
        writeOptions.success?.();
      }
      if (options.duplicateWriteCallbacks) {
        writeOptions.fail?.({ errMsg: "writeNdefMessage:fail duplicate" });
        writeOptions.success?.();
      }
    },
    close(closeOptions?: CallbackOptions) {
      calls.push("close");
      closeOptions?.success?.();
    }
  };

  const adapter = {
    onDiscovered(nextListener: (result: unknown) => void) {
      calls.push("onDiscovered");
      listener = nextListener;
    },
    offDiscovered(nextListener: (result: unknown) => void) {
      calls.push("offDiscovered");
      assert.equal(nextListener, listener, "解绑必须传同一个 listener");
    },
    startDiscovery(startOptions: CallbackOptions) {
      calls.push("startDiscovery");
      if (options.startError !== undefined) {
        startOptions.fail?.(options.startError);
        return;
      }
      startOptions.success?.();
      if (options.autoDiscover === false) {
        return;
      }
      const discoveries = options.discoveries ?? [[]];
      for (const messages of discoveries) {
        listener?.({ messages, techs: ["android.nfc.tech.Ndef"] });
      }
    },
    stopDiscovery(stopOptions?: CallbackOptions) {
      calls.push("stopDiscovery");
      stopOptions?.success?.();
    },
    getNdef() {
      calls.push("getNdef");
      return ndef;
    }
  };

  const platform = options.platform ?? "android";
  globalWithWx.wx = {
    getSystemInfoSync() {
      return {
        platform,
        system: platform === "ios" ? "iOS 18.0" : "Android 15"
      };
    },
    getNFCAdapter() {
      calls.push("getNFCAdapter");
      return adapter;
    }
  };

  return {
    calls,
    writes,
    writtenUris,
    writtenTexts,
    writtenTokens,
    completeConnect() {
      pendingConnect?.success?.();
    },
    discover(messages: unknown) {
      listener?.({ messages, techs: ["android.nfc.tech.Ndef"] });
    }
  };
}

const payload: NfcWritePayload = {
  text: TAG_TEXT,
  aarPackage: "com.tencent.mm"
};

test("buildNdefRecords 生成 URI/AAR 两条，URI code 与完整凭证 URL 字节正确", () => {
  const records = buildNdefRecords(payload);
  assert.equal(records.length, 2);
  assert.deepEqual(bytes(records[0].id), []);
  // 0x55 是 NDEF Well-known 的 `U`（URI 记录）。
  assert.deepEqual(bytes(records[0].type), [0x55]);
  /*
   * payload = [URI code][URI]。
   *
   * code 必须是 0（= 后面是完整 URI）。这不是随便选的：微信**自己**生成 URI 记录
   * 时要能识别出这是一个 URL，用 0 表示不做前缀压缩，最简单也最难出错。
   */
  // payload = [URI code][URI]；code 0 表示"后面是完整 URI"，不做前缀压缩。
  const uriPayload = bytes(records[0].payload);
  assert.equal(uriPayload[0], 0x00, "URI code 必须是 0");
  assert.deepEqual(
    uriPayload.slice(1),
    ascii(tagTokenToUri(TAG_TEXT)),
    "URI 正文应当是完整的凭证 URL"
  );
});

test("写入的凭证 URL 形如 https://gxf.invalid/t/<凭证>，且能原样读回", () => {
  /*
   * 微信自带的 URI 写入要求一个合法 URL，裸凭证不是 URL，所以必须包一层 scheme。
   * 这里把「包进去」与「读回来」成对钉住：只测其中一个都可能掩盖不对称的改动。
   */
  const uri = tagTokenToUri(TAG_TOKEN);
  assert.equal(uri, `https://gxf.invalid/t/${TAG_TOKEN}`);
  assert.equal(parseTagText(uri)?.token, TAG_TOKEN, "写进去的 URL 必须能读回凭证");
  /*
   * `.invalid` 是 RFC 2606 保留域名，规范保证永不解析 —— 用它当容器就不会产生
   * 流量与费用，也不可能被别人抢注后指向别处。这条断言防止有人日后随手换成真域名。
   */
  assert.ok(uri.includes(".invalid/"), "凭证 URL 必须用保留域名 .invalid");
});

test("buildNdefRecords 的 AAR type/package 都是官方 ASCII 字节", () => {
  const records = buildNdefRecords(payload);
  assert.deepEqual(bytes(records[1].id), []);
  assert.deepEqual(bytes(records[1].type), ascii("android.com:pkg"));
  assert.deepEqual(bytes(records[1].payload), ascii("com.tencent.mm"));
});

test("buildNdefRecords 拒绝末尾孤立代理项，避免写入损坏 UTF-8", () => {
  assert.throws(
    () => buildNdefRecords({ ...payload, text: `校园失物\ud800` }),
    /无效字符/
  );
});

test("标签内容：能读回凭证（物品 id）", () => {
  const parsed = parseTagText(TAG_TEXT);
  assert.ok(parsed);
  assert.equal(parsed.token, TAG_TOKEN);
  assert.equal(parsed.tagText, TAG_TEXT);
  // 首尾空白不影响判定：微信读到的内容可能带空白。
  assert.equal(parseTagText(`  ${TAG_TEXT}\n`)?.token, TAG_TOKEN);
});

test("标签内容：不是我们的标签一律拒绝（读卡器会送来任何人的标签）", () => {
  /*
   * 判定必须严格到「整段内容恰好是一个凭证」。若改成「从中搜出一个像凭证的
   * 串」，别人标签上碰巧出现的同类文字就会被当成我们的 id，进而查出别人的物品。
   */
  assert.equal(parseTagText(`我的标签 ${TAG_TOKEN}`), null);
  assert.equal(parseTagText("随便什么文字"), null);
  assert.equal(parseTagText(`物品：保温杯\n备注：${TAG_TOKEN}`), null);
  assert.equal(parseTagText(""), null);
  // 格式细节：先导错、长度错、含非法字符都不算。
  assert.equal(parseTagText("gxf_太短"), null);
  assert.equal(parseTagText(`gxfx_${"k".repeat(43)}`), null);
  assert.equal(parseTagText(`gxf_${"!".repeat(43)}`), null);
  assert.equal(parseTagText(`gxf_${"k".repeat(42)}`), null);
  assert.equal(parseTagText(`gxf_${"k".repeat(44)}`), null);
  // 旧格式（链接）仍然认，免得已贴出去的实物标签失效。
  assert.equal(parseTagText(`https://nfc.guixun.local/t/${TAG_TOKEN}`)?.token, TAG_TOKEN);
  assert.equal(parseTagText(`weixin://dl/business/?t=${TAG_TOKEN}`)?.token, TAG_TOKEN);
  assert.equal(parseTagText("https://example.com/other"), null);
});

test("readNdefTagContent 认得我们写出去的 URI 记录（否则会不认识自己的标签）", () => {
  /*
   * 我们现在写出去的是 **URI 记录**（微信自带的写入只接受 URL）。只读 Text 记录的
   * 实现会「不认识自己写出去的标签」——后果有两处，都很隐蔽：
   *   - 覆盖保护把自己的标签当成别人的内容，拒绝重写；
   *   - 读卡（scanNfcTag）读不出凭证，拾获者碰了标签却没反应。
   * 所以这里必须直接钉住。
   */
  const written = buildNdefRecords(payload);
  assert.equal(readNdefTagContent(written)?.token, TAG_TOKEN, "必须认得自己写的 URI 标签");
  // 覆盖保护据此判断「这是我们的标签」，允许重写。
  assert.equal(hasTagContent(written), true);

  // 别人的链接仍然不是我们的。
  assert.equal(readNdefTagContent([uriRecord("https://example.com/other")]), null);
  assert.equal(readNdefTagContent([uriRecord("weixin://dl/business/?t=someone-else")]), null);
});

test("scanNfcTag 从 URI 记录读出凭证（拾获者的真实读卡路径）", async () => {
  /*
   * 这是拾获者碰一下标签时真正发生的事：微信把标签内容作为 **URI 记录**送过来。
   * 用 `buildNdefRecords` 的真实字节构造读到的内容，而不是手工拼一条假记录 ——
   * 否则写与读可能各自自洽、合起来却不匹配。
   */
  const asReadBack = buildNdefRecords(payload);
  const fake = installFakeWx({ discoveries: [[...asReadBack]] });

  const content = await scanNfcTag();
  assert.equal(content.token, TAG_TOKEN);
  assert.equal(count(fake.calls, "connect"), 0, "读卡不应连接");
  assert.equal(fake.writes.length, 0, "读卡不应写入");
  assert.equal(count(fake.calls, "close"), 1);
});

test("readNdefTagContent 从 Text 记录读出凭证，忽略 AAR 与别人的文本", () => {
  const content = readNdefTagContent([aarRecord(), textRecord(TAG_TEXT)]);
  assert.equal(content?.token, TAG_TOKEN);
  // 别人的纯文本标签 → 不是我们的。
  assert.equal(readNdefTagContent([textRecord("这是我的名片")]), null);
  // 没有任何 Text 记录 → null。
  assert.equal(readNdefTagContent([aarRecord()]), null);
});

test("readNdefTagContent 兼容嵌套 records 与完整 onDiscovered 结果", () => {
  const discovery = {
    messages: [{ records: [aarRecord(), { records: [textRecord(TAG_TEXT)] }] }],
    techs: []
  };
  assert.equal(readNdefTagContent(discovery)?.token, TAG_TOKEN);
  assert.equal(readNdefTagContent(discovery.messages)?.token, TAG_TOKEN);
});

test("readNdefTagContent 忽略坏 Text 记录并继续找后面的好记录", () => {
  // UTF-16（bit7=1）不读；语言码长度越界不读；payload 只有状态字节不读。
  const utf16 = textRecord(TAG_TEXT, { status: 0x82 });
  const badLanguage = textRecord(TAG_TEXT, { status: 0x3f });
  const tooShort: NdefRecord = {
    id: new ArrayBuffer(0),
    type: buffer([0x54]),
    payload: buffer([0x02])
  };
  assert.equal(readNdefTagContent([utf16]), null);
  assert.equal(readNdefTagContent([badLanguage]), null);
  assert.equal(readNdefTagContent([tooShort]), null);
  assert.equal(readNdefTagContent([null, 42, {}, { type: null, payload: null }]), null);
  // 坏记录在前、好记录在后：仍要能读到。
  assert.equal(readNdefTagContent([utf16, tooShort, textRecord(TAG_TEXT)])?.token, TAG_TOKEN);
  // 坏 UTF-8 字节（孤立续字节）不能崩，返回到后续记录继续找。
  const broken = textRecord("", { payloadBytes: [0xc0, 0xaf] });
  assert.equal(readNdefTagContent([broken, textRecord(TAG_TEXT)])?.token, TAG_TOKEN);
});

test("readNdefTextRecord 返回任何文本（供覆盖保护判断标签是否已有别人的内容）", () => {
  assert.equal(readNdefTextRecord([textRecord("别人的文字")]), "别人的文字");
  assert.equal(readNdefTextRecord([aarRecord()]), null);
});

test("readNdefScheme 仍能读旧 URI 标签（历史标签不因改版作废）", () => {
  assert.equal(
    readNdefScheme([uriRecord("weixin://dl/business/?t=code0")]),
    "weixin://dl/business/?t=code0"
  );
  assert.equal(
    readNdefScheme([uriRecord("example.com/plain", 0x04)]),
    "https://example.com/plain"
  );
});

test("HTTP 前缀可被识别但最终被协议白名单拒绝", () => {
  assert.equal(readNdefScheme([uriRecord("example.com", 0x01)]), null);
  assert.equal(readNdefScheme([uriRecord("example.com", 0x03)]), null);
  assert.equal(readNdefScheme([uriRecord("http://example.com")]), null);
  assert.equal(readNdefScheme([uriRecord("javascript:alert(1)")]), null);
});

test("readNdefScheme 兼容嵌套 records 和完整 onDiscovered 结果", () => {
  const scheme = "https://example.com/nested";
  const discovery = {
    messages: [
      {
        records: [aarRecord(), { records: [uriRecord("example.com/nested", 0x04)] }]
      }
    ],
    techs: []
  };
  assert.equal(readNdefScheme(discovery), scheme);
  assert.equal(readNdefScheme(discovery.messages), scheme);
});

/** 任意一段旧的 scheme 文本，只用于「坏数据」用例，不参与新的写入路径。 */
const LEGACY_SCHEME = "weixin://dl/business/?t=legacy-tag";

test("readNdefScheme 忽略 AAR、异常字节和未知 URI code", () => {
  assert.equal(readNdefScheme([aarRecord("weixin://dl/business/?t=aar")]), null);
  assert.equal(readNdefScheme(null), null);
  assert.equal(readNdefScheme({ messages: "not-an-array" }), null);
  assert.equal(readNdefScheme([null, 42, {}, { type: null, payload: null }]), null);

  const malformed: NdefRecord[] = [
    { id: new ArrayBuffer(0), type: buffer([0x54]), payload: buffer([0, ...ascii(LEGACY_SCHEME)]) },
    { id: new ArrayBuffer(0), type: buffer([0x55]), payload: new ArrayBuffer(0) },
    { id: new ArrayBuffer(0), type: buffer([0x55]), payload: buffer([0]) },
    { id: new ArrayBuffer(0), type: buffer([0x55]), payload: buffer([0x05, ...ascii(LEGACY_SCHEME)]) },
    { id: new ArrayBuffer(0), type: buffer([0x55]), payload: buffer([0, 0xc0, 0xaf]) },
    { id: new ArrayBuffer(0), type: buffer([0x55, 0x00]), payload: buffer([0, ...ascii(LEGACY_SCHEME)]) }
  ];
  assert.equal(readNdefScheme(malformed), null);
});

test("坏记录之后仍能找到有效 URI", () => {
  const valid = uriRecord(LEGACY_SCHEME);
  assert.equal(readNdefScheme([{ type: "bad", payload: 1 }, valid]), LEGACY_SCHEME);
});

test("首选路径：让微信自己生成 URI 记录（真机验证过能写成功的那条）", async () => {
  /*
   * 这条断言锁住的是**真机行为**，不是审美。
   *
   * 历史上出现过一次回归：为了让标签上不出现网址，`texts` 被提到首选，`uris`
   * 被压到最后。但那三条写法从未上过真机，实测全被拒；而其中一条又抛出不可重试的
   * 错误，循环当场中断 —— 唯一验证过的写法一次都没跑到。所以首选必须是 `uris`。
   *
   * 若有人日后按"标签里不该有网址"的直觉把它调回去，这条会变红。
   */
  const fake = installFakeWx({ discoveries: [[aarRecord()]] });

  await writeNfcTag(payload);

  assert.equal(fake.writes.length, 1);
  assert.deepEqual(
    fake.writtenUris[0],
    [tagTokenToUri(TAG_TEXT)],
    "首选应当把凭证交给微信生成 URI 记录"
  );
  assert.deepEqual(fake.writtenTexts[0], [], "首选不依赖 texts");
  // 只自己带 AAR：URI 记录交给微信生成，自己不拼。
  assert.equal(fake.writes[0].length, 1, "首选路径只自己带 AAR");
  assert.deepEqual(bytes(fake.writes[0][0]!.payload), ascii("com.tencent.mm"));
});

test("首写被拒后按 uris → texts → 仅 AAR 的顺序退让", async () => {
  /*
   * 「内容被拒」（13012）时要换下一种写法。顺序必须固定成这条链，
   * 而且每一次都得真的把凭证带出去 —— 否则换了写法却写了个空标签。
   */
  const fake = installFakeWx({
    discoveries: [[aarRecord()]],
    failFirstWrite: { errCode: 13012, errMsg: "writeNdefMessage:fail parse NdefMessage failed" }
  });

  await writeNfcTag(payload);

  assert.equal(fake.writes.length, 2, "第一次被拒后换第二种写法");
  assert.deepEqual(fake.writtenUris[0], [tagTokenToUri(TAG_TEXT)], "第一种走 uris");
  assert.deepEqual(fake.writtenUris[1], [], "第二种不再用 uris");
  assert.deepEqual(fake.writtenTexts[0], [], "第一种不提交 texts");
  assert.deepEqual(fake.writtenTexts[1], [TAG_TEXT], "第二种提交 texts");
  // 两种都只自己带 AAR：正文记录交给微信生成。
  assert.equal(fake.writes[0].length, 1);
  assert.equal(fake.writes[1].length, 1);
  // 两种写法落盘的都必须是我们给的那个凭证。
  assert.equal(fake.writtenTokens[0], TAG_TEXT);
  assert.equal(fake.writtenTokens[1], TAG_TEXT);
});

test("四种写法全被拒时如实报错，且说明四种都试过", async () => {
  /*
   * 全链路失败时的文案必须能区分「试完了」与「中途被不可重试的错误拦住」。
   * 这里是**真的试完了**四种。
   */
  const fake = installFakeWx({
    discoveries: [[aarRecord()]],
    writeError: {
      errCode: 13012,
      errMsg: "writeNdefMessage:fail parse NdefMessage failed"
    }
  });

  await assert.rejects(writeNfcTag(payload), /第 4 种写法/);
  assert.equal(fake.writes.length, 4, "四种写法各试一次");
  assert.deepEqual(fake.writtenUris[0], [tagTokenToUri(TAG_TEXT)], "第一条走 uris");
  assert.deepEqual(fake.writtenUris.slice(1), [[], [], []], "后续三条都不再带网址");
  assert.deepEqual(fake.writtenTexts[1], [TAG_TEXT], "第二条走 texts");
  assert.deepEqual(fake.writtenTexts[2], [], "第三条只写 AAR");
  // 最后一条是自己拼的原始记录：URI + AAR 两条都在。
  assert.deepEqual(bytes(fake.writes[3][0]!.type), [0x55], "第四条是自己拼的 URI 记录");
});

test("是我们自己的凭证时可重写，重复 onDiscovered 也只写一次且清理一次", async () => {
  const fake = installFakeWx({
    discoveries: [[textRecord(TAG_TEXT)], [textRecord(TAG_TEXT)]],
    duplicateWriteCallbacks: true
  });

  await writeNfcTag(payload);

  assert.equal(fake.writes.length, 1);
  // 写进去的凭证必须与 payload 一致，而不是被改过或写空。
  assert.equal(fake.writtenTokens[0], TAG_TEXT);
  assert.equal(count(fake.calls, "connect"), 1);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
  assert.equal(count(fake.calls, "stopDiscovery"), 1);
  assert.equal(count(fake.calls, "close"), 1);
});

test("标签已有别人的链接时拒绝覆盖，不 connect/write 并完整清理", async () => {
  const fake = installFakeWx({
    discoveries: [[uriRecord("weixin://dl/business/?t=another-item")]]
  });

  await assert.rejects(writeNfcTag(payload), /已有其他内容.*取消覆盖/);
  assert.equal(count(fake.calls, "connect"), 0);
  assert.equal(fake.writes.length, 0);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
  assert.equal(count(fake.calls, "stopDiscovery"), 1);
  assert.equal(count(fake.calls, "close"), 1);
});

test("标签已有别人的文字时拒绝覆盖（保护原数据）", async () => {
  const fake = installFakeWx({
    discoveries: [[textRecord("这是我的名片，请勿覆盖")]]
  });

  await assert.rejects(writeNfcTag(payload), /已有其他内容.*取消覆盖/);
  assert.equal(fake.writes.length, 0);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
});

test("已有 HTTP URI 即使不在读取白名单内，也不能被当成空标签覆盖", async () => {
  const fake = installFakeWx({
    discoveries: [[uriRecord("example.com/existing", 0x03)]]
  });

  await assert.rejects(writeNfcTag(payload), /已有其他内容/);
  assert.equal(fake.writes.length, 0);
});

test("只有 AAR 的标签可写入，重复 write success/fail 不影响清理", async () => {
  const fake = installFakeWx({
    discoveries: [[aarRecord()]],
    duplicateWriteCallbacks: true
  });

  await writeNfcTag(payload);
  assert.equal(fake.writes.length, 1);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
  assert.equal(count(fake.calls, "stopDiscovery"), 1);
  assert.equal(count(fake.calls, "close"), 1);
});

test("scanNfcTag 读回标签里的凭证，不连接、不写入并清理", async () => {
  const fake = installFakeWx({
    discoveries: [
      [{ records: [aarRecord(), textRecord(TAG_TEXT)] }],
      [textRecord(`gxf_${"m".repeat(43)}`)]
    ]
  });

  const content = await scanNfcTag();
  // 读卡只拿到 id，物品信息要拿它去服务端查 —— 这正是设计意图。
  assert.equal(content.token, TAG_TOKEN);
  assert.equal(content.tagText, TAG_TEXT);
  assert.equal(count(fake.calls, "connect"), 0);
  assert.equal(fake.writes.length, 0);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
  assert.equal(count(fake.calls, "stopDiscovery"), 1);
  assert.equal(count(fake.calls, "close"), 1);
});

test("scanNfcTag 遇到不是我们的标签时给中文提示并清理", async () => {
  const fake = installFakeWx({ discoveries: [[aarRecord()]] });
  await assert.rejects(scanNfcTag(), /不是「校园失物」的标签/);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
  assert.equal(count(fake.calls, "stopDiscovery"), 1);
  assert.equal(count(fake.calls, "close"), 1);
});

test("超时后清理，迟到的 connect.success 不得再写入", async () => {
  const fake = installFakeWx({
    discoveries: [[aarRecord()]],
    delayConnect: true
  });

  await assert.rejects(writeNfcTag(payload, { timeoutMs: 5 }), /NFC 写入超时/);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
  assert.equal(count(fake.calls, "stopDiscovery"), 1);
  assert.equal(count(fake.calls, "close"), 1);

  fake.completeConnect();
  fake.discover([textRecord(TAG_TEXT)]);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fake.writes.length, 0);
});

test("scanNfcTag 一直没有发现标签时按读取超时清理", async () => {
  const fake = installFakeWx({ autoDiscover: false });
  await assert.rejects(scanNfcTag({ timeoutMs: 5 }), /NFC 读取超时/);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
  assert.equal(count(fake.calls, "stopDiscovery"), 1);
  assert.equal(count(fake.calls, "close"), 0);
});

test("startDiscovery 的 13001 转成 NFC 未开启提示并清理", async () => {
  const fake = installFakeWx({
    startError: { errCode: 13001, errMsg: "startDiscovery:fail nfc is not enabled" }
  });
  await assert.rejects(scanNfcTag(), /NFC 未开启.*系统设置/);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
  assert.equal(count(fake.calls, "stopDiscovery"), 1);
});

test("写入 API 失败转成中文，并保留清理行为", async () => {
  const fake = installFakeWx({
    discoveries: [[aarRecord()]],
    writeError: { errMsg: "writeNdefMessage:fail" }
  });
  await assert.rejects(writeNfcTag(payload), /写入 NFC 标签失败/);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
  assert.equal(count(fake.calls, "stopDiscovery"), 1);
  assert.equal(count(fake.calls, "close"), 1);
});

test("开发者工具和不支持 NFC 的环境有明确提示", async () => {
  const devtools = installFakeWx({ platform: "devtools" });
  assert.match(nfcSupportMessage() ?? "", /开发者工具.*真机|开发者工具.*手机微信/);
  await assert.rejects(writeNfcTag(payload), /开发者工具/);
  assert.equal(count(devtools.calls, "getNFCAdapter"), 0);

  globalWithWx.wx = {};
  assert.match(nfcSupportMessage() ?? "", /不支持 NFC/);
  await assert.rejects(scanNfcTag(), /不支持 NFC/);
});

test("iOS 提示系统碰一碰可读但不可写，write 不创建 Adapter", async () => {
  const fake = installFakeWx({ platform: "ios" });
  assert.match(nfcSupportMessage() ?? "", /iPhone.*碰一碰.*不支持写入/);
  await assert.rejects(writeNfcTag(payload), /iPhone.*不支持写入/);
  assert.equal(count(fake.calls, "getNFCAdapter"), 0);
});

test("Android 且存在 Adapter 时 nfcSupportMessage 返回 null", () => {
  installFakeWx({ platform: "android" });
  assert.equal(nfcSupportMessage(), null);
});

test("estimateNdefMessageBytes 按 NDEF 规范计算，并能指出超出 NTAG213 容量", () => {
  /*
   * 手算期望值，而不是抄一个数字：
   *   URI 记录：1(头) + 1(type) + 1(长度) + 1(type 内容) + payload
   *   payload = 1(URI code) + UTF-8(凭证 URL)
   *   AAR 记录：1 + 1 + 1 + 15("android.com:pkg") + 13("com.tencent.mm")
   * 外层再各加 TLV 与终止符。
   */
  const uriPayload = 1 + ascii(tagTokenToUri(TAG_TEXT)).length;
  const message =
    1 + 1 + 1 + 1 + uriPayload + (1 + 1 + 1 + "android.com:pkg".length + "com.tencent.mm".length);
  const expected = message + 1 + 1 + 1;
  assert.equal(estimateNdefMessageBytes(payload), expected);

  /*
   * 微信自带的 URI 写入要求一个完整 URL，所以报文里必然含 `https://gxf.invalid/t/`
   * 这段固定前缀（25 字节）+ AAR（35 字节），整条约 100 字节 —— 仍低于 NTAG213
   * 的 137 字节，常见的圆形贴纸够用。
   *
   * 这个数字要如实反映**整条报文**，不能只报凭证本身的大小：否则真机上容量不足时，
   * 用户看到的字节数会小于实际，反而更难判断原因。
   */
  assert.ok(
    estimateNdefMessageBytes(payload) <= NTAG213_CAPACITY_BYTES,
    `应装得下 NTAG213（${estimateNdefMessageBytes(payload)} / ${NTAG213_CAPACITY_BYTES} 字节）`
  );

  /*
   * 容量检查本身不能被绕过：换一段足够长的内容（模拟以后有人往标签里塞东西），
   * 必须能报出「装不下」。只断言「装得下」无法区分「估算正常」与「函数恒定返回小数」。
   */
  const longText = `${TAG_TOKEN}${"测".repeat(40)}`;
  const longBytes = estimateNdefMessageBytes({ ...payload, text: longText });
  assert.ok(
    longBytes > NTAG213_CAPACITY_BYTES,
    `长内容应超过 NTAG213 的 ${NTAG213_CAPACITY_BYTES} 字节，实际 ${longBytes}`
  );
  assert.ok(longBytes > estimateNdefMessageBytes(payload));
});

test("四种写法都被拒时如实报错，并说明已经试过四种", async () => {
  const fake = installFakeWx({
    discoveries: [[aarRecord()]],
    writeError: {
      errCode: 13012,
      errMsg: "writeNdefMessage:fail parse NdefMessage failed"
    }
  });

  const error = await writeNfcTag(payload).then(
    () => null,
    (reason: unknown) => reason as Error
  );
  assert.ok(error);
  assert.match(error.message, /NDEF 内容被系统拒绝/);
  /*
   * 这一次是**真的试完了**四种（13012 属于"内容被拒"，每次失败都值得换下一种写法）。
   * 文案必须写明是在第 4 种上失败 —— 否则与「中途被不可重试错误拦住」那种情况
   * 混在一起，读的人会以为还有没试过的写法。
   */
  assert.equal(fake.writes.length, 4, "应当四种写法各试一次");
  assert.equal(
    /第 4 种写法/.test(error.message),
    true,
    "四种都失败时应说明是在第 4 种写法上失败"
  );
  assert.equal(count(fake.calls, "connect"), 1);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
  assert.equal(count(fake.calls, "stopDiscovery"), 1);
  assert.equal(count(fake.calls, "close"), 1);
});

test("贴卡类错误不换写法：13017 只试一次，不浪费时间让用户再碰", async () => {
  const fake = installFakeWx({
    discoveries: [[aarRecord()]],
    writeError: { errCode: 13017, errMsg: "writeNdefMessage:fail system internal error" }
  });
  await assert.rejects(writeNfcTag(payload), /错误码 13017/);
  /*
   * 换写法只对"内容被拒"有意义；13017 是系统/贴卡问题，再换一次写法只会让用户
   * 多贴一次手机，而且会掩盖真正的原因。
   */
  assert.equal(fake.writes.length, 1, "贴卡类错误不应重试");
});

test("13017 系统内部错误：附错误码、原始信息与数据字节数", async () => {
  const fake = installFakeWx({
    discoveries: [[aarRecord()]],
    writeError: { errCode: 13017, errMsg: "writeNdefMessage:fail system internal error" }
  });

  const error = await writeNfcTag(payload).then(
    () => null,
    (reason: unknown) => reason as Error
  );
  assert.ok(error, "13017 必须抛出错误，不能假报成功");
  assert.match(error.message, /错误码 13017/);
  assert.match(error.message, /标签离开感应区或标签容量不足/);
  // 报出的字节数必须与估算函数一致，否则用户按它换标签会被误导。
  assert.match(error.message, new RegExp(`本条数据约 ${estimateNdefMessageBytes(payload)} 字节`));
  // 贴卡类错误换写法没有意义，因此只尝试一次。
  assert.equal(fake.writes.length, 1);
});

test("无错误码时不再把 API 名当成关键词：连接类错误仍报连接失败", async () => {
  const fake = installFakeWx({
    discoveries: [[aarRecord()]],
    writeError: { errMsg: "writeNdefMessage:fail tech has not connected" }
  });
  await assert.rejects(writeNfcTag(payload), /连接 NFC 标签失败/);
});
