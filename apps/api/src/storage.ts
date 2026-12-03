import { createWriteStream, mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import COS from "cos-nodejs-sdk-v5";

/**
 * 图片存储。
 *
 * 云托管**不支持挂载硬盘**，容器重建后本地磁盘上的文件会全部丢失，
 * 所以正式版必须把图片写进对象存储（底层是腾讯云 COS）。
 * 本机开发没有云环境凭据，仍然写本地磁盘——两种实现由环境变量自动选择，
 * 上层代码不需要关心用的是哪一种。
 *
 * ## 为什么走 COS SDK 而不是对象存储的 HTTP 接口
 *
 * 微信提供了三个服务端接口，但只有 SDK 这条路可用：
 *
 *   - `https://api.weixin.qq.com/tcb/uploadfile` 需要 `access_token`，
 *     而我们**故意不配 AppSecret**（云托管直接从请求头给 openid），
 *     所以拿不到 access_token；
 *   - `/_/cos/getauth` 只返回临时密钥，本身不是上传接口；
 *   - COS SDK 用临时密钥签名后直传 COS，是官方文档推荐的服务端上传方式。
 *
 * ## 元数据是这个模块最容易漏的一环
 *
 * 官方文档明确：「**文件缺少元数据时，小程序端无法访问**」。
 * 也就是说，即使上传成功（HTTP 200）、文件也在桶里，小程序 `<image>`
 * 依然读不出来，而且报错不会指向元数据。所以每次上传都必须先调
 * `/_/cos/metaid/encode` 拿到签名串，再作为 `x-cos-meta-fileid` 头写入。
 *
 * 这里用 `openid: ""`（管理端形态）而不是上传者 openid：图片是公开的
 * 失物招领配图，不应对单个用户设限。若以后要收紧成「仅创建者可读」，
 * 需要把真实的 openid 传进来，并注意那条路径下小程序端只能自己读写。
 */

/** 图片存储的统一接口。 */
export interface ImageStorage {
  /** 存储后端名称，用于状态展示与排错。 */
  readonly kind: "local" | "cos";
  /**
   * 保存一张图片，返回可直接给小程序 `<image>` 用的地址。
   *
   * 本地后端返回 `/uploads/xxx.jpg`；对象存储返回
   * `cloud://<环境ID>.<存储桶>/<路径>`（小程序原生识别这种写法）。
   */
  save(input: {
    buffer: Buffer;
    /** 文件扩展名，不含点，如 `jpg`。 */
    extension: string;
    /** MIME 类型，写入对象存储时需要。 */
    contentType: string;
  }): Promise<{ url: string }>;
}

export interface StorageConfig {
  /** 对象存储桶名称，来自「云托管控制台 → 对象存储 → 存储配置」。 */
  bucket: string;
  /** 存储桶地域，默认上海。 */
  region: string;
  /** 云托管环境 ID（`CBR_ENV_ID`），用于拼 `cloud://` 地址。 */
  environmentId: string;
  /**
   * 开放接口服务的基础地址。
   *
   * 默认指向微信的 `api.weixin.qq.com`。抽出来是为了让测试能指向本地假服务，
   * 从而在不联网、不持有真实密钥的前提下验证密钥申请与元数据写入这两步——
   * 它们恰好是最容易写错、而且写错时小程序端才会发现的部分。
   */
  openApiBase?: string;
  /**
   * COS 请求域名覆盖，仅测试使用。
   *
   * 生产环境必须留空，让 SDK 按 `Region` 推导出
   * `cos.<region>.myqcloud.com`。测试指向本地假服务器后，就能在真实
   * HTTP 请求上验证元数据头确实被发了出去，而不是只验证我们传了参数。
   */
  cosDomain?: string;
}

/* ------------------------------------------------------------------ */
/* 本地磁盘后端                                                        */
/* ------------------------------------------------------------------ */

/**
 * 写本地磁盘。用于本机开发与局域网演示。
 *
 * 注意：容器里**不要**用这个后端——云托管不支持挂载硬盘，
 * 重启后图片就没了。
 */
export function createLocalImageStorage(uploadsDir: string): ImageStorage {
  return {
    kind: "local",
    async save({ buffer, extension }) {
      const filename = `${randomUUID()}.${extension}`;
      mkdirSync(uploadsDir, { recursive: true });
      // 用 createWriteStream 而不是 writeFileSync：上传是并发发生的，
      // 同步写会阻塞事件循环，把其他请求一起拖住。
      await new Promise<void>((resolve, reject) => {
        const stream = createWriteStream(join(uploadsDir, filename));
        stream.on("error", reject);
        stream.on("finish", resolve);
        stream.end(buffer);
      });
      return { url: `/uploads/${filename}` };
    }
  };
}

/* ------------------------------------------------------------------ */
/* 对象存储后端                                                        */
/* ------------------------------------------------------------------ */

/** 开放接口服务的默认基础地址（微信侧）。 */
const DEFAULT_OPEN_API_BASE = "http://api.weixin.qq.com";

/**
 * 开放接口请求的超时。
 *
 * **必须显式设置**：`fetch` 在没有超时的情况下，遇到对端不响应（网络不可达、
 * 连接被丢包、服务端卡住）会一直挂着。在云托管里这会直接把请求拖到
 * `callContainer` 的 15 秒上限才失败，而且日志里没有任何线索。
 * 设成远小于 15 秒，让失败快速且可解释。
 */
const OPEN_API_TIMEOUT_MS = 6_000;

/**
 * 临时密钥缓存。
 *
 * 为什么必须缓存：临时密钥默认有效期约 30 分钟，而一次「发布」可能连续上传
 * 三张图。不缓存的话每个文件都会去申请一次密钥，既慢又可能触发限流。
 * 文档还提示 `metaid/encode` 要「注意访问频率」，所以这里也把并发的
 * 密钥申请合并成一次（in-flight 去重）。
 */
let cachedCredential:
  | {
      tmpSecretId: string;
      tmpSecretKey: string;
      token: string;
      /** 毫秒时间戳。 */
      expiresAt: number;
    }
  | undefined;
let inflightCredential: Promise<{
  tmpSecretId: string;
  tmpSecretKey: string;
  token: string;
  expiresAt: number;
}> | undefined;

/**
 * 清掉密钥缓存。仅供测试使用。
 *
 * 生产代码不该调它：缓存存在的意义就是避免每次上传都去申请密钥。
 */
export function resetCredentialCacheForTest(): void {
  cachedCredential = undefined;
  inflightCredential = undefined;
}

/** 提前 5 分钟过期，避免请求发出时密钥刚好失效。 */
const CREDENTIAL_SAFETY_WINDOW_MS = 5 * 60_000;

/**
 * 临时密钥的有效期，用于反推签发时间（COS SDK 要求传 StartTime）。
 *
 * 微信返回的 ExpiredTime 是「申请时刻 + 有效期」，但**不返回申请时刻本身**，
 * 所以只能按这个常量反推。官方文档的示例有效期是 30 分钟。
 */
const CREDENTIAL_TTL_MS = 30 * 60_000;

async function fetchCredential(openApiBase: string) {
  const response = await fetch(`${openApiBase}/_/cos/getauth`, {
    method: "GET",
    signal: AbortSignal.timeout(OPEN_API_TIMEOUT_MS)
  });
  if (!response.ok) {
    throw new Error(
      `申请对象存储临时密钥失败：HTTP ${response.status}。` +
        `请确认已在云托管控制台开通「开放接口服务」。`
    );
  }

  const body = (await response.json()) as {
    TmpSecretId?: string;
    TmpSecretKey?: string;
    Token?: string;
    ExpiredTime?: string | number;
  };

  if (!body.TmpSecretId || !body.TmpSecretKey || !body.Token) {
    throw new Error(
      "对象存储临时密钥返回不完整，通常是「开放接口服务」未开通，" +
        `或开通后没有重新部署版本。原始返回：${JSON.stringify(body)}`
    );
  }

  // ExpiredTime 是「秒级时间戳」的字符串形式，也可能直接给秒数。
  const expiredSeconds = Number(body.ExpiredTime ?? 0);
  const expiresAt =
    Number.isFinite(expiredSeconds) && expiredSeconds > 0
      ? expiredSeconds * 1000
      : Date.now() + 25 * 60_000;

  return {
    tmpSecretId: body.TmpSecretId,
    tmpSecretKey: body.TmpSecretKey,
    token: body.Token,
    expiresAt
  };
}

async function getCredential(openApiBase: string) {
  if (
    cachedCredential &&
    cachedCredential.expiresAt - CREDENTIAL_SAFETY_WINDOW_MS > Date.now()
  ) {
    return cachedCredential;
  }
  // 并发去重：多个文件同时上传时只申请一次密钥。
  inflightCredential ??= fetchCredential(openApiBase)
    .then((credential) => {
      cachedCredential = credential;
      return credential;
    })
    .finally(() => {
      inflightCredential = undefined;
    });
  return inflightCredential;
}

/**
 * 申请文件元数据。
 *
 * 这一步不能省：没有它，文件虽然上传成功，但**小程序端读不出来**。
 */
async function encodeMetadata(
  openApiBase: string,
  bucket: string,
  cloudPath: string
): Promise<string> {
  const response = await fetch(`${openApiBase}/_/cos/metaid/encode`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(OPEN_API_TIMEOUT_MS),
    body: JSON.stringify({
      // 管理端形态：空字符串表示不绑定到某个上传者。
      openid: "",
      bucket,
      paths: [cloudPath]
    })
  });

  const body = (await response.json()) as {
    errcode?: number;
    errmsg?: string;
    respdata?: { x_cos_meta_field_strs?: string[] };
  };

  if (body.errcode !== 0) {
    throw new Error(
      `申请文件元数据失败：errcode=${body.errcode} errmsg=${body.errmsg ?? ""}`
    );
  }

  const metaid = body.respdata?.x_cos_meta_field_strs?.[0];
  if (!metaid) {
    throw new Error(
      "申请文件元数据失败：返回里没有 x_cos_meta_field_strs。" +
        "没有元数据的文件小程序端无法访问。"
    );
  }
  return metaid;
}

/**
 * 写对象存储。
 *
 * 保存后返回 `cloud://<环境ID>.<存储桶>/<路径>`，小程序 `<image>` 原生识别
 * 这种地址，不需要再换临时链接。
 */
export function createCosImageStorage(
  config: StorageConfig,
  cosInstance?: COS
): ImageStorage {
  const openApiBase = config.openApiBase ?? DEFAULT_OPEN_API_BASE;

  /**
   * 回调里没拿到密钥时的标记。
   *
   * 因为不能从回调里抛（见下方注释），只能置一个标记，让 `save()` 把错误
   * 抛给调用方。正常情况下走不到这里——`save()` 会**先**把密钥取好，
   * 取不到就直接失败，不会进到 SDK。这是兜底。
   */
  let credentialFailed = false;

  const cos =
    cosInstance ??
    new COS({
      // 仅在测试里设置；生产留空，由 SDK 按 Region 推导
      // `cos.<region>.myqcloud.com`。
      //
      // 注意必须放在**构造函数**上：SDK 的上传路径读的是实例级的
      // `options.Domain`，把 Domain 写在 putObject 的参数里不会生效
      // （它只被 getObjectUrl 读取）。写错位置上测试会真的访问腾讯云。
      ...(config.cosDomain
        ? { Domain: config.cosDomain, Protocol: "http:" }
        : {}),
      // SDK 默认**没有**请求超时。而云托管调用小程序的整条链路只有 15 秒
      // 预算（`callContainer` 超时上限），若 COS 侧连接卡住，请求会一直挂在
      // 那里直到被小程序判定超时，用户看到的是「发布失败」但日志里没有
      // 明确原因。这里设一个远小于 15 秒的上限，让失败快速、可解释。
      Timeout: 8_000,
      // SDK 每次签名前都会回调这里取密钥。`save()` 已经预热过缓存，
      // 所以正常情况下这里只是把缓存里的密钥交给 SDK，是同步的。
      getAuthorization: (_options, callback) => {
        const credential = cachedCredential;
        if (
          !credential ||
          credential.expiresAt - CREDENTIAL_SAFETY_WINDOW_MS <= Date.now()
        ) {
          // 走到这里说明 save() 的预热没有生效（理论不可达）。
          //
          // 这里**绝对不能不调用 callback 就返回**：SDK 会一直等下去，
          // putObject 的 promise 永不落地。实测确认会永久挂起——
          // 在云托管上表现为请求卡到 15 秒超时才失败，且日志无任何线索。
          // 所以宁可给一份必然被服务端拒绝的凭据，让请求快速失败。
          credentialFailed = true;
        }
        // StartTime 是必填：SDK 用它算签名时间，能避免容器与 COS
        // 之间有钟差时签名被拒。取「过期时间往前推有效期」而不是
        // Date.now()，是为了让缓存中的密钥始终对应同一段时间窗。
        const issuedAt = Math.floor(
          ((credential?.expiresAt ?? Date.now() + CREDENTIAL_TTL_MS) -
            CREDENTIAL_TTL_MS) /
            1000
        );
        callback({
          TmpSecretId: credential?.tmpSecretId ?? "",
          TmpSecretKey: credential?.tmpSecretKey ?? "",
          SecurityToken: credential?.token ?? "",
          StartTime: issuedAt,
          ExpiredTime: Math.floor(
            (credential?.expiresAt ?? Date.now() + CREDENTIAL_TTL_MS) / 1000
          )
        });
      }
    });

  return {
    kind: "cos",
    async save({ buffer, extension, contentType }) {
      credentialFailed = false;

      // 按日期分目录，避免单个前缀下对象过多（COS 按前缀列举会变慢）。
      const date = new Date().toISOString().slice(0, 10);
      const cloudPath = `items/${date}/${randomUUID()}.${extension}`;

      // 密钥与元数据都是「上传的前置条件」，互相独立，并发取。
      //
      // 密钥必须在这里先取好：一旦进了 putObject，SDK 就会用
      // getAuthorization 回调索取密钥，而那条路径**没有超时也没有重试**，
      // 拿不到就永久挂起（见回调内注释）。先取就让失败停在我们的代码里，
      // 可以正常抛错、正常写日志。
      const [metaid] = await Promise.all([
        encodeMetadata(openApiBase, config.bucket, cloudPath),
        getCredential(openApiBase)
      ]);

      try {
        // 注意 SDK 在非 2xx 时是**抛错**而不是返回非 200 的结果，
        // 所以这里不需要检查 statusCode。
        await cos.putObject({
          Bucket: config.bucket,
          Region: config.region,
          Key: cloudPath,
          Body: buffer,
          ContentLength: buffer.length,
          ContentType: contentType,
          Headers: {
            // 关键：缺这个头，小程序端读不到文件。
            "x-cos-meta-fileid": metaid
          }
        });
      } finally {
        // 兜底：若回调发现缓存里没有密钥（见 getAuthorization 内注释），
        // 说明这次上传用的是一份必然无效的凭据。即便 SDK 没报错，
        // 也不能把可能没真正写成功的地址返回给调用方。
        if (credentialFailed) {
          throw new Error(
            "上传对象存储失败：临时密钥缓存意外失效。请重新部署服务后重试。"
          );
        }
      }

      return {
        url: `cloud://${config.environmentId}.${config.bucket}/${cloudPath}`
      };
    }
  };
}

/* ------------------------------------------------------------------ */
/* 选择实现                                                            */
/* ------------------------------------------------------------------ */

/**
 * 从环境变量读对象存储配置。
 *
 * `CBR_ENV_ID` 由云托管自动注入，所以「有没有它」就等于「是不是在云托管里跑」。
 */
export function readStorageConfig(
  environment: NodeJS.ProcessEnv = process.env
): StorageConfig | null {
  const environmentId = environment.CBR_ENV_ID?.trim() ?? "";
  const bucket = environment.COS_BUCKET?.trim() ?? "";
  if (!environmentId || !bucket) {
    return null;
  }
  return {
    environmentId,
    bucket,
    region: environment.COS_REGION?.trim() || "ap-shanghai"
  };
}

/**
 * 按环境挑一个后端。
 *
 * 判据是「对象存储配置是否齐全」而不是「是不是云托管」：配置不全时
 * 回退到本地磁盘，这样开发环境不用配任何东西就能跑。容器里若没配好，
 * 会在启动日志里看到明确提示（见 `describeStorage`）。
 */
export function createImageStorage(options: {
  uploadsDir: string;
  environment?: NodeJS.ProcessEnv;
  /** 供测试注入假实现。 */
  cosInstance?: COS;
}): ImageStorage {
  const config = readStorageConfig(options.environment);
  if (!config) {
    return createLocalImageStorage(options.uploadsDir);
  }
  return createCosImageStorage(
    config,
    options.cosInstance as COS | undefined
  );
}

/**
 * 描述当前会选用哪个后端。
 *
 * 只读配置、不创建实例，因此可以在打启动日志时调用（那时还没有实例）。
 * 容器里若显示「本地磁盘」，说明 COS 配置没生效——图片会写进容器磁盘，
 * 重建后丢失，而这个问题在功能上看不出来，只有过了很久才发现图片没了。
 */
export function describeStorageConfig(
  environment: NodeJS.ProcessEnv = process.env
): string {
  const config = readStorageConfig(environment);
  if (config) {
    return `图片存储：对象存储（COS，桶 ${config.bucket} / 地域 ${config.region}）`;
  }
  return (
    "图片存储：本地磁盘（未配置 CBR_ENV_ID 或 COS_BUCKET）"
  );
}
