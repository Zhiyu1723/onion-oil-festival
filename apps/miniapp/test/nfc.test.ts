import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  buildNdefRecords,
  estimateNdefMessageBytes,
  nfcSupportMessage,
  NTAG213_CAPACITY_BYTES,
  readNdefScheme,
  scanNfcTag,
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
      writeOptions: CallbackOptions & { records: NdefRecord[]; uris?: string[] }
    ) {
      calls.push("writeNdefMessage");
      writes.push(writeOptions.records);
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
    completeConnect() {
      pendingConnect?.success?.();
    },
    discover(messages: unknown) {
      listener?.({ messages, techs: ["android.nfc.tech.Ndef"] });
    }
  };
}

const payload: NfcWritePayload = {
  scheme: "weixin://dl/business/?t=guixun%20tag",
  aarPackage: "com.tencent.mm"
};

test("buildNdefRecords 只生成 URI/AAR 两条，URI type/code 与完整 scheme 字节正确", () => {
  const records = buildNdefRecords(payload);
  assert.equal(records.length, 2);
  assert.deepEqual(bytes(records[0].id), []);
  assert.deepEqual(bytes(records[0].type), [0x55]);
  assert.deepEqual(bytes(records[0].payload), [0, ...ascii(payload.scheme)]);
});

test("buildNdefRecords 的 AAR type/package 都是官方 ASCII 字节", () => {
  const records = buildNdefRecords(payload);
  assert.deepEqual(bytes(records[1].id), []);
  assert.deepEqual(bytes(records[1].type), ascii("android.com:pkg"));
  assert.deepEqual(bytes(records[1].payload), ascii("com.tencent.mm"));
});

test("buildNdefRecords 拒绝末尾孤立代理项，避免写入损坏 UTF-8", () => {
  assert.throws(
    () => buildNdefRecords({ ...payload, scheme: "weixin://dl/business/?t=\ud800" }),
    /无效字符/
  );
});

test("readNdefScheme 支持完整 URI code 0 与常见 HTTPS 前缀", () => {
  assert.equal(
    readNdefScheme([uriRecord("weixin://dl/business/?t=code0")]),
    "weixin://dl/business/?t=code0"
  );
  assert.equal(
    readNdefScheme([uriRecord("https://example.com/full")]),
    "https://example.com/full"
  );
  assert.equal(
    readNdefScheme([uriRecord("example.com/www", 0x02)]),
    "https://www.example.com/www"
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

test("readNdefScheme 忽略 AAR、异常字节和未知 URI code", () => {
  assert.equal(readNdefScheme([aarRecord("weixin://dl/business/?t=aar")]), null);
  assert.equal(readNdefScheme(null), null);
  assert.equal(readNdefScheme({ messages: "not-an-array" }), null);
  assert.equal(readNdefScheme([null, 42, {}, { type: null, payload: null }]), null);

  const malformed: NdefRecord[] = [
    { id: new ArrayBuffer(0), type: buffer([0x54]), payload: buffer([0, ...ascii(payload.scheme)]) },
    { id: new ArrayBuffer(0), type: buffer([0x55]), payload: new ArrayBuffer(0) },
    { id: new ArrayBuffer(0), type: buffer([0x55]), payload: buffer([0]) },
    { id: new ArrayBuffer(0), type: buffer([0x55]), payload: buffer([0x05, ...ascii(payload.scheme)]) },
    { id: new ArrayBuffer(0), type: buffer([0x55]), payload: buffer([0, 0xc0, 0xaf]) },
    { id: new ArrayBuffer(0), type: buffer([0x55, 0x00]), payload: buffer([0, ...ascii(payload.scheme)]) }
  ];
  assert.equal(readNdefScheme(malformed), null);
});

test("坏记录之后仍能找到有效 URI", () => {
  const valid = uriRecord(payload.scheme);
  assert.equal(readNdefScheme([{ type: "bad", payload: 1 }, valid]), payload.scheme);
});

test("相同 scheme 可重写，重复 onDiscovered 也只写一次且清理一次", async () => {
  const fake = installFakeWx({
    discoveries: [
      [uriRecord(payload.scheme)],
      [uriRecord(payload.scheme)]
    ],
    duplicateWriteCallbacks: true
  });

  await writeNfcTag(payload);

  assert.equal(fake.writes.length, 1);
  assert.deepEqual(fake.writes[0].map(bytesRecord), buildNdefRecords(payload).map(bytesRecord));
  assert.equal(count(fake.calls, "connect"), 1);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
  assert.equal(count(fake.calls, "stopDiscovery"), 1);
  assert.equal(count(fake.calls, "close"), 1);
});

test("已有不同 scheme 时拒绝覆盖，不 connect/write 并完整清理", async () => {
  const fake = installFakeWx({
    discoveries: [[uriRecord("weixin://dl/business/?t=another-item")]]
  });

  await assert.rejects(writeNfcTag(payload), /已绑定其他链接.*取消覆盖/);
  assert.equal(count(fake.calls, "connect"), 0);
  assert.equal(fake.writes.length, 0);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
  assert.equal(count(fake.calls, "stopDiscovery"), 1);
  assert.equal(count(fake.calls, "close"), 1);
});

test("已有 HTTP URI 即使不在读取白名单内，也不能被当成空标签覆盖", async () => {
  const fake = installFakeWx({
    discoveries: [[uriRecord("example.com/existing", 0x03)]]
  });

  await assert.rejects(writeNfcTag(payload), /已绑定其他链接/);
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

test("scanNfcTag 发现即读取嵌套 URI，不连接、不写入并清理", async () => {
  const fake = installFakeWx({
    discoveries: [
      [{ records: [aarRecord(), uriRecord("example.com/found", 0x04)] }],
      [uriRecord("weixin://dl/business/?t=duplicate")]
    ]
  });

  assert.equal(await scanNfcTag(), "https://example.com/found");
  assert.equal(count(fake.calls, "connect"), 0);
  assert.equal(fake.writes.length, 0);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
  assert.equal(count(fake.calls, "stopDiscovery"), 1);
  assert.equal(count(fake.calls, "close"), 1);
});

test("scanNfcTag 找不到有效 scheme 时给中文错误并清理", async () => {
  const fake = installFakeWx({ discoveries: [[aarRecord()]] });
  await assert.rejects(scanNfcTag(), /未在 NFC 标签中找到有效/);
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
  fake.discover([uriRecord(payload.scheme)]);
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
  // 本用例的 scheme 为 36 字符：URI 记录 41 字节 + AAR 32 字节 + TLV 3 字节。
  assert.equal(estimateNdefMessageBytes(payload), 76);

  const longScheme = `weixin://dl/business/?t=${"a".repeat(160)}`;
  const longBytes = estimateNdefMessageBytes({ ...payload, scheme: longScheme });
  assert.ok(
    longBytes > NTAG213_CAPACITY_BYTES,
    `长链接应超过 NTAG213 的 ${NTAG213_CAPACITY_BYTES} 字节，实际 ${longBytes}`
  );
  assert.ok(longBytes > estimateNdefMessageBytes(payload));
});

test("13012 解析失败：明确是内容被拒，并改用微信生成的 URI 记录重试", async () => {
  const fake = installFakeWx({
    discoveries: [[aarRecord()]],
    writeError: {
      errCode: 13012,
      errMsg: "writeNdefMessage:fail parse NdefMessage failed"
    }
  });

  await assert.rejects(writeNfcTag(payload), /NDEF 内容被系统拒绝/);
  assert.equal(fake.writes.length, 2, "内容被拒时应换一种记录写法重试");
  assert.deepEqual(
    fake.writes[0].map(bytesRecord),
    buildNdefRecords(payload).map(bytesRecord)
  );
  assert.equal(fake.writes[1].length, 1, "第二次只提交 AAR，URI 交给微信生成");
  assert.equal(count(fake.calls, "connect"), 1);
  assert.equal(count(fake.calls, "offDiscovered"), 1);
  assert.equal(count(fake.calls, "stopDiscovery"), 1);
  assert.equal(count(fake.calls, "close"), 1);
});

test("无错误码但内容被拒时：重试并说明已尝试两种写法", async () => {
  const fake = installFakeWx({
    discoveries: [[aarRecord()]],
    writeError: { errMsg: "writeNdefMessage:fail invalid parameter" }
  });
  await assert.rejects(writeNfcTag(payload), /已尝试 2 种记录写法均被拒绝/);
  assert.equal(fake.writes.length, 2);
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
  assert.match(error.message, /本条数据约 76 字节/);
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

function bytesRecord(record: NdefRecord): number[][] {
  return [bytes(record.id), bytes(record.type), bytes(record.payload)];
}
