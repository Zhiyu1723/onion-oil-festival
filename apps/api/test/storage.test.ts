import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createCosImageStorage, createImageStorage, createLocalImageStorage, describeStorageConfig, readStorageConfig, resetCredentialCacheForTest, type StorageConfig } from "../src/storage.js";

/**
 * 图片存储的验证。
 *
 * 对象存储这部分**不联网**也能测到关键行为，做法是起一个本地假服务器同时
 * 扮演两个角色：
 *
 *   1. 微信开放接口服务（`/_/cos/getauth`、`/_/cos/metaid/encode`）；
 *   2. COS 本身（接收 `putObject`）。
 *
 * 这样就能在**真实的 HTTP 请求**上断言「元数据头确实发出去了」，
 * 而不是只断言我们自己传了什么参数——后者无法发现 SDK 层面把 header
 * 丢掉或改名的情况，而那正是「文件上传成功但小程序读不出来」的成因。
 */

/* ------------------------------------------------------------------ */
/* 假服务器                                                            */
/* ------------------------------------------------------------------ */

interface CapturedRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/**
 * 起一台假服务器，同时提供开放接口与 COS 上传端点。
 *
 * `overrides` 用来制造异常返回（例如元数据接口报错），
 * 用于验证错误能被清楚地暴露出来，而不是变成一个看不懂的签名失败。
 */
async function startFakeWechat(overrides: {
  getAuth?: () => { status: number; body: unknown };
  encode?: () => { status: number; body: unknown };
  putStatus?: number;
} = {}) {
  const requests: CapturedRequest[] = [];
  /**
   * 记录所有进来的连接。
   *
   * COS SDK 用的是 keep-alive 连接池，响应结束后 socket 仍然开着。
   * 只调 `server.close()` 会一直等这些空闲 socket 关闭，于是测试挂住
   * （实测：跑完 12 个用例后进程再也不退出）。所以关闭时要主动 destroy。
   */
  const sockets = new Set<import("node:net").Socket>();

  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      requests.push({
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body
      });

      const url = request.url ?? "";

      if (url.startsWith("/_/cos/getauth")) {
        const result = overrides.getAuth?.() ?? {
          status: 200,
          body: {
            TmpSecretId: "AKID-fake-secret-id",
            TmpSecretKey: "fake-secret-key",
            Token: "fake-session-token",
            // 一小时后过期，避免测试期间触发重新申请。
            ExpiredTime: String(Math.floor(Date.now() / 1000) + 3600)
          }
        };
        response.writeHead(result.status, { "content-type": "application/json" });
        response.end(JSON.stringify(result.body));
        return;
      }

      if (url.startsWith("/_/cos/metaid/encode")) {
        const result = overrides.encode?.() ?? {
          status: 200,
          body: {
            errcode: 0,
            errmsg: "ok",
            respdata: { x_cos_meta_field_strs: ["encoded-metaid-value"] }
          }
        };
        response.writeHead(result.status, { "content-type": "application/json" });
        response.end(JSON.stringify(result.body));
        return;
      }

      // 其余当作 COS 的 putObject。
      const status = overrides.putStatus ?? 200;
      response.writeHead(status, { "content-type": "application/xml" });
      response.end(status === 200 ? "<Empty/>" : "<Error><Code>Stub</Code></Error>");
    });
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("假服务器没有拿到端口");
  }
  const base = `http://127.0.0.1:${address.port}`;

  return {
    base,
    /** 只给 COS SDK 用的 `host:port` 形式。 */
    host: `127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) {
          socket.destroy();
        }
        server.close(() => resolve());
      })
  };
}

function cosConfig(base: string, host: string): StorageConfig {
  return {
    bucket: "7465-testenv-1258717764",
    region: "ap-shanghai",
    environmentId: "testenv-abc123",
    openApiBase: base,
    cosDomain: host
  };
}

/** 1×1 的 PNG，足够当作「一张图片」。 */
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64"
);

/* ------------------------------------------------------------------ */
/* 本地磁盘后端（开发环境仍然用这条）                                   */
/* ------------------------------------------------------------------ */

test("本地后端：写入文件并返回 /uploads/ 地址", async (context) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "storage-local-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));

  const storage = createLocalImageStorage(root);
  assert.equal(storage.kind, "local");

  const { url } = await storage.save({
    buffer: PNG_BYTES,
    extension: "png",
    contentType: "image/png"
  });

  assert.match(url, /^\/uploads\/[0-9a-f-]{36}\.png$/);
  const filename = url.replace("/uploads/", "");
  assert.deepEqual(readdirSync(root), [filename], "应当真的写出一个文件");
  assert.deepEqual(readFileSync(path.join(root, filename)), PNG_BYTES);
});

test("本地后端：目录不存在时会自动创建", async (context) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "storage-mkdir-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));

  // 指向一个还不存在的子目录。
  const nested = path.join(root, "a", "b", "uploads");
  const storage = createLocalImageStorage(nested);
  await storage.save({
    buffer: PNG_BYTES,
    extension: "jpg",
    contentType: "image/jpeg"
  });
  assert.equal(readdirSync(nested).length, 1);
});

/* ------------------------------------------------------------------ */
/* 选择实现                                                            */
/* ------------------------------------------------------------------ */

test("后端选择：没有云环境配置时回退到本地磁盘", () => {
  const storage = createImageStorage({
    uploadsDir: os.tmpdir(),
    environment: {}
  });
  assert.equal(storage.kind, "local");
  assert.match(describeStorageConfig({}), /本地磁盘/);
});

test("后端选择：CBR_ENV_ID 与 COS_BUCKET 齐全时用对象存储", () => {
  const environment = {
    CBR_ENV_ID: "prod-env-123",
    COS_BUCKET: "6537-prod-env-123-1300000000"
  };
  const storage = createImageStorage({ uploadsDir: os.tmpdir(), environment });
  assert.equal(storage.kind, "cos");

  const described = describeStorageConfig(environment);
  assert.match(described, /对象存储/);
  assert.match(described, /6537-prod-env-123-1300000000/, "描述里应带上桶名，便于排错");
});

test("后端选择：只配了 CBR_ENV_ID 时仍回退本地（缺桶名无法上传）", () => {
  const storage = createImageStorage({
    uploadsDir: os.tmpdir(),
    environment: { CBR_ENV_ID: "prod-env-123" }
  });
  assert.equal(
    storage.kind,
    "local",
    "桶名缺失时必须回退，否则会在运行期才报错"
  );
});

test("存储配置：地域默认上海，可用 COS_REGION 覆盖", () => {
  const base = { CBR_ENV_ID: "e1", COS_BUCKET: "b1" };
  assert.equal(readStorageConfig(base)?.region, "ap-shanghai");
  assert.equal(
    readStorageConfig({ ...base, COS_REGION: "ap-beijing" })?.region,
    "ap-beijing"
  );
});

/* ------------------------------------------------------------------ */
/* 对象存储后端                                                        */
/* ------------------------------------------------------------------ */

test("对象存储：返回 cloud:// 地址，且格式符合小程序识别规则", async (context) => {
  resetCredentialCacheForTest();
  const fake = await startFakeWechat();
  context.after(async () => {
    await fake.close();
  });

  const storage = createCosImageStorage(cosConfig(fake.base, fake.host));
  const { url } = await storage.save({
    buffer: PNG_BYTES,
    extension: "jpg",
    contentType: "image/jpeg"
  });

  // 形如 cloud://<环境ID>.<存储桶>/<路径>
  assert.match(url, /^cloud:\/\/testenv-abc123\.7465-testenv-1258717764\/items\//);
  assert.match(url, /\.jpg$/);
});

test("对象存储：上传请求带上 x-cos-meta-fileid（缺了小程序就读不到）", async (context) => {
  resetCredentialCacheForTest();
  const fake = await startFakeWechat();
  context.after(async () => {
    await fake.close();
  });

  const storage = createCosImageStorage(cosConfig(fake.base, fake.host));
  const { url } = await storage.save({
    buffer: PNG_BYTES,
    extension: "png",
    contentType: "image/png"
  });

  const put = fake.requests.find((r) => r.method === "PUT");
  assert.ok(put, `应当发出 PUT 请求，实际捕获：${fake.requests.map((r) => r.method + " " + r.url).join(", ")}`);

  // 这是本文件最重要的一条断言：元数据头必须在**真实请求**上出现。
  // 官方文档：「文件缺少元数据时，小程序端无法访问」——缺了它上传会
  // 返回 200，但小程序里图片是空的，且报错不会指向这里。
  assert.equal(
    put.headers["x-cos-meta-fileid"],
    "encoded-metaid-value",
    "上传时必须带上元数据头"
  );

  // 顺带确认元数据里的路径与返回地址一致，避免「元数据签名的是 A，
  // 实际传到 B」这种错位。
  const encodeRequest = fake.requests.find((r) =>
    r.url.startsWith("/_/cos/metaid/encode")
  );
  assert.ok(encodeRequest);
  const encodeBody = JSON.parse(encodeRequest.body) as {
    bucket: string;
    paths: string[];
    openid: string;
  };
  assert.equal(encodeBody.bucket, "7465-testenv-1258717764");
  assert.equal(encodeBody.openid, "", "管理端形态用空字符串 openid");
  const urlPath = url.split("/").slice(3).join("/");
  assert.equal(
    encodeBody.paths[0],
    urlPath,
    "元数据签的路径必须与实际上传路径一致"
  );
});

test("对象存储：Content-Type 按图片类型设置（否则可能被当成下载）", async (context) => {
  resetCredentialCacheForTest();
  const fake = await startFakeWechat();
  context.after(async () => {
    await fake.close();
  });

  const storage = createCosImageStorage(cosConfig(fake.base, fake.host));
  await storage.save({
    buffer: PNG_BYTES,
    extension: "png",
    contentType: "image/png"
  });

  const put = fake.requests.find((r) => r.method === "PUT");
  assert.equal(put?.headers["content-type"], "image/png");
});

test("对象存储：并发上传只申请一次临时密钥", async (context) => {
  resetCredentialCacheForTest();
  const fake = await startFakeWechat();
  context.after(async () => {
    await fake.close();
  });

  const storage = createCosImageStorage(cosConfig(fake.base, fake.host));

  // 一次发布可能连传三张图。若不缓存/不去重，每张都会申请一次密钥，
  // 既慢又可能触发限流。
  await Promise.all(
    [1, 2, 3].map(() =>
      storage.save({
        buffer: PNG_BYTES,
        extension: "png",
        contentType: "image/png"
      })
    )
  );

  const authCalls = fake.requests.filter((r) =>
    r.url.startsWith("/_/cos/getauth")
  ).length;
  assert.equal(authCalls, 1, `临时密钥应当只申请一次，实际 ${authCalls} 次`);

  // 但每个文件都要有自己的元数据，不能因为共用密钥就共用元数据。
  const encodeCalls = fake.requests.filter((r) =>
    r.url.startsWith("/_/cos/metaid/encode")
  ).length;
  assert.equal(encodeCalls, 3);
  const puts = fake.requests.filter((r) => r.method === "PUT");
  assert.equal(puts.length, 3);
});

test("对象存储：元数据申请失败时明确报错，而不是上传成功却没有元数据", async (context) => {
  resetCredentialCacheForTest();
  const fake = await startFakeWechat({
    encode: () => ({ status: 200, body: { errcode: 40001, errmsg: "bad" } })
  });
  context.after(async () => {
    await fake.close();
  });

  const storage = createCosImageStorage(cosConfig(fake.base, fake.host));
  await assert.rejects(
    () =>
      storage.save({
        buffer: PNG_BYTES,
        extension: "png",
        contentType: "image/png"
      }),
    /申请文件元数据失败/
  );

  // 关键：元数据失败时必须**不要**去传文件——传了也是一个小程序读不到的
  // 孤儿文件，徒增清理成本。
  assert.equal(
    fake.requests.filter((r) => r.method === "PUT").length,
    0,
    "拿不到元数据就不该上传"
  );
});

test("对象存储：元数据返回缺少字段时也要报错", async (context) => {
  resetCredentialCacheForTest();
  const fake = await startFakeWechat({
    encode: () => ({ status: 200, body: { errcode: 0, respdata: {} } })
  });
  context.after(async () => {
    await fake.close();
  });

  const storage = createCosImageStorage(cosConfig(fake.base, fake.host));
  await assert.rejects(
    () =>
      storage.save({
        buffer: PNG_BYTES,
        extension: "png",
        contentType: "image/png"
      }),
    /x_cos_meta_field_strs/
  );
});

test("对象存储：临时密钥接口不可用时，报错要指向「开放接口服务」", async (context) => {
  resetCredentialCacheForTest();
  const fake = await startFakeWechat({
    getAuth: () => ({ status: 404, body: { errcode: 404, errmsg: "not found" } })
  });
  context.after(async () => {
    await fake.close();
  });

  const storage = createCosImageStorage(cosConfig(fake.base, fake.host));
  // 常见起因就是没开「开放接口服务」，或开通后没有重新部署版本。
  // 错误信息里点出这一条能省掉一轮排查。
  await assert.rejects(
    () =>
      storage.save({
        buffer: PNG_BYTES,
        extension: "png",
        contentType: "image/png"
      }),
    /开放接口服务/
  );
});

test("对象存储：密钥返回不完整时报错并提示重新部署", async (context) => {
  resetCredentialCacheForTest();
  const fake = await startFakeWechat({
    getAuth: () => ({ status: 200, body: { TmpSecretId: "only-id" } })
  });
  context.after(async () => {
    await fake.close();
  });

  const storage = createCosImageStorage(cosConfig(fake.base, fake.host));
  await assert.rejects(
    () =>
      storage.save({
        buffer: PNG_BYTES,
        extension: "png",
        contentType: "image/png"
      }),
    /重新部署/
  );
});

test("对象存储：上传失败（非 200）时抛错，不返回地址", async (context) => {
  resetCredentialCacheForTest();
  const fake = await startFakeWechat({ putStatus: 403 });
  context.after(async () => {
    await fake.close();
  });

  const storage = createCosImageStorage(cosConfig(fake.base, fake.host));
  // SDK 在非 2xx 时是抛错，而不是返回一个带 statusCode 的结果，
  // 所以这里只需确认错误确实冒了出来（而不是悄悄返回一个地址）。
  await assert.rejects(() =>
    storage.save({
      buffer: PNG_BYTES,
      extension: "png",
      contentType: "image/png"
    })
  );
});

test("对象存储：拿不到临时密钥时不会打死进程", async (context) => {
  resetCredentialCacheForTest();
  const fake = await startFakeWechat({
    getAuth: () => ({ status: 500, body: { errcode: -1, errmsg: "system error" } })
  });
  context.after(async () => {
    await fake.close();
  });

  const storage = createCosImageStorage(cosConfig(fake.base, fake.host));
  // 防的是一个真实的坑：SDK 在**同步栈**里调用 getAuthorization，从那里
  // 抛出的错误不会被转成 putObject 的 reject，而是变成 uncaughtException
  // 直接结束进程（实测确认）。所以回调里必须自己接住，再由 save() 抛出。
  //
  // 注意这里**不注册 uncaughtException 监听器**去捕获逃逸：那会把测试
  // 进程自己的错误处理改掉，反而让测试挂住。若回归成直接抛，进程会崩，
  // 测试运行器会以非零退出码报失败——这本身就是可观测的信号。
  await assert.rejects(
    () =>
      storage.save({
        buffer: PNG_BYTES,
        extension: "png",
        contentType: "image/png"
      }),
    /开放接口服务/
  );
});

test("对象存储：按日期分目录存放", async (context) => {
  resetCredentialCacheForTest();
  const fake = await startFakeWechat();
  context.after(async () => {
    await fake.close();
  });

  const storage = createCosImageStorage(cosConfig(fake.base, fake.host));
  await storage.save({
    buffer: PNG_BYTES,
    extension: "png",
    contentType: "image/png"
  });

  const today = new Date().toISOString().slice(0, 10);
  const put = fake.requests.find((r) => r.method === "PUT");
  assert.match(
    put?.url ?? "",
    new RegExp(`^/items/${today}/`),
    "按日期分目录，避免单前缀下对象过多"
  );
});
