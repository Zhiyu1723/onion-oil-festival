/**
 * 问微信服务器：这个账号能生成哪些「拉起小程序」的链接，哪种是永久有效的。
 *
 * ## 为什么必须实测
 *
 * 官方文档站抓不到正文（只返回导航框架），搜索接口也不可用。
 * 而这些能力**是否向个人主体开放、生成的链接有没有有效期**，
 * 只有一个权威来源：微信接口自己。它接受或拒绝的理由比任何二手说法准确。
 *
 * ## 为什么盯「永久有效」
 *
 * 物品上贴的 NFC 标签是长期存在的。如果链接 30 天后失效，
 * 那这条路上的标签到期就变成废纸 —— 所以「能否生成永久链接」
 * 决定了这个方案到底能不能用，而不是锦上添花。
 *
 * ## 用法
 *
 *   1. 小程序后台 → 开发管理 → 开发设置 → 生成 AppSecret
 *   2. 填进仓库根目录 .env 的 WX_APPSECRET=
 *   3. node scripts/probe-wechat-links.mjs
 *
 * 脚本只读凭据、只发查询请求，**不写任何东西**（不部署、不改数据库）。
 * 失败也照常打印错误码，因为「被拒绝的理由」正是我们要的信息。
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");
const PAGES_PATH = "/pages/publish/index";

function readEnv(file) {
  const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const map = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line.trim());
    if (match) map[match[1]] = match[2].trim();
  }
  return map;
}

const env = readEnv(path.join(repoRoot, ".env"));
const appId = env.WX_APPID ?? "";
const appSecret = env.WX_APPSECRET ?? "";

/** 常见错误码的处置建议，避免看到数字还要去查。 */
const HINTS = {
  40001: "AppSecret 不对（或已被重置，需要重新生成）",
  40125: "AppSecret 无效，请重新生成",
  40164: "本机 IP 不在白名单：后台「开发管理 → 开发设置 → IP 白名单」里加上本机公网 IP",
  41002: "缺少 appid",
  45009: "接口调用频率超限，等一会儿再试",
  48001: "该接口未获授权（**账号类型不支持这个能力**，这是关键信息）",
  85074: "小程序未发布过线上版本 / 主体类型不支持",
  85400: "未获得该能力（通常是能力未申请或未审核通过）",
  9300501: "该能力未申请或未审核通过"
};

function explain(payload) {
  const hint = HINTS[payload.errcode];
  return hint ? `  → ${hint}` : "";
}

async function post(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
  return await response.json();
}

const results = [];
function record(label, outcome, detail) {
  results.push({ label, outcome, detail });
  const mark = outcome === "ok" ? "✓" : outcome === "no" ? "✗" : "·";
  console.log(`  ${mark} ${label}`);
  if (detail) console.log(`      ${detail}`);
}

console.log("");
console.log(`  AppID:     ${appId || "（未配置）"}`);
console.log(`  AppSecret: ${appSecret ? `已配置（${appSecret.length} 字符）` : "**未配置**"}`);
console.log("");

if (!appId || !appSecret) {
  console.log(
    "  缺少 AppID 或 AppSecret，无法询问微信。\n" +
      "  到小程序后台「开发管理 → 开发设置」生成 AppSecret，\n" +
      "  填进仓库根目录 .env 的 WX_APPSECRET= 后重跑本脚本。\n"
  );
  process.exit(0);
}

/* ------------------------------------------------------------------ */
/* 1. access_token                                                     */
/* ------------------------------------------------------------------ */

console.log("【1】access_token（一切服务端接口的前提）");
const tokenUrl =
  "https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential" +
  `&appid=${encodeURIComponent(appId)}&secret=${encodeURIComponent(appSecret)}`;
const tokenPayload = await (await fetch(tokenUrl, { signal: AbortSignal.timeout(15000) })).json();

if (!tokenPayload.access_token) {
  record("获取 access_token", "no", `errcode=${tokenPayload.errcode} ${tokenPayload.errmsg}${explain(tokenPayload)}`);
  console.log("\n  拿不到 access_token，后面都做不了，先解决这一条。\n");
  process.exit(0);
}
record("获取 access_token", "ok", `有效期 ${tokenPayload.expires_in} 秒`);
console.log("");

const at = encodeURIComponent(tokenPayload.access_token);

/* ------------------------------------------------------------------ */
/* 2. 普通 URL Scheme                                                  */
/* ------------------------------------------------------------------ */

console.log("【2】普通 URL Scheme（wxa/generatescheme）");
console.log("     这是「能不能不靠 model_id 拉起小程序」的关键。");
const schemeBody = { jump_wxa: { path: PAGES_PATH, query: "", env_version: "release" } };

const expireTrue = await post(
  `https://api.weixin.qq.com/wxa/generatescheme?access_token=${at}`,
  { ...schemeBody, is_expire: true }
);
if (expireTrue.openlink) {
  record("有期限的 Scheme（30 天）", "ok", expireTrue.openlink.slice(0, 90) + "…");
} else {
  record("有期限的 Scheme（30 天）", "no", `errcode=${expireTrue.errcode} ${expireTrue.errmsg}${explain(expireTrue)}`);
}

const expireFalse = await post(
  `https://api.weixin.qq.com/wxa/generatescheme?access_token=${at}`,
  { ...schemeBody, is_expire: false }
);
if (expireFalse.openlink) {
  record("永久有效的 Scheme", "ok", expireFalse.openlink.slice(0, 90) + "…");
  console.log("      ★ 这一条能用：标签可以长期有效，不必依赖 model_id");
} else {
  record("永久有效的 Scheme", "no", `errcode=${expireFalse.errcode} ${expireFalse.errmsg}${explain(expireFalse)}`);
  console.log("      → 这条不行；下面还有别的形式可以试");
}
console.log("");

/* ------------------------------------------------------------------ */
/* 3. URL Link（较新的一种形式）                                        */
/* ------------------------------------------------------------------ */

console.log("【3】URL Link（wxa/generate_urllink）—— 与 Scheme 平行的另一种形式");
for (const isExpire of [true, false]) {
  const label = isExpire ? "URL Link（有期限）" : "URL Link（永久有效）";
  const payload = await post(
    `https://api.weixin.qq.com/wxa/generate_urllink?access_token=${at}`,
    { path: PAGES_PATH, query: "", is_expire: isExpire, env_version: "release" }
  );
  if (payload.url_link) {
    record(label, "ok", payload.url_link.slice(0, 90) + "…");
  } else {
    record(label, "no", `errcode=${payload.errcode} ${payload.errmsg}${explain(payload)}`);
  }
}
console.log("");

/* ------------------------------------------------------------------ */
/* 4. NFC 专用 Scheme（改编依赖的那个）                                */
/* ------------------------------------------------------------------ */

console.log("【4】NFC 专用 Scheme（wxa/generatenfcscheme）—— 官方 NFC 碰一碰");
console.log("     需要硬件设备接入 + 「NFC 标签调起小程序」能力审核通过后拿到的 model_id。");
const modelId = env.WX_NFC_MODEL_ID || "PROBE_NOT_A_REAL_MODEL_ID";
if (!env.WX_NFC_MODEL_ID) {
  console.log("     （.env 里没配 WX_NFC_MODEL_ID，用占位值探一下错误码）");
}
const nfcPayload = await post(
  `https://api.weixin.qq.com/wxa/generatenfcscheme?access_token=${at}`,
  {
    model_id: modelId,
    jump_wxa: { path: PAGES_PATH, query: "", env_version: "release" },
    is_expire: false
  }
);
if (nfcPayload.openlink) {
  record("NFC 专用 Scheme", "ok", nfcPayload.openlink.slice(0, 90) + "…");
} else {
  record("NFC 专用 Scheme", "no", `errcode=${nfcPayload.errcode} ${nfcPayload.errmsg}${explain(nfcPayload)}`);
  console.log("     ★ 这个错误码就是「个人主体能不能用官方 NFC 碰一碰」的直接证据。");
}
console.log("");

/* ------------------------------------------------------------------ */
/* 5. 小程序码（兜底方案，通常最稳）                                   */
/* ------------------------------------------------------------------ */

console.log("【5】小程序码（二维码兜底方案）");
const codePayload = await post(
  `https://api.weixin.qq.com/wxa/getwxacodeunlimit?access_token=${at}`,
  { scene: "probe", page: PAGES_PATH.replace(/^\//, ""), check_path: false, env_version: "release" }
);
if (codePayload.errcode) {
  record("getwxacodeunlimit", "no", `errcode=${codePayload.errcode} ${codePayload.errmsg}${explain(codePayload)}`);
} else {
  // 成功时返回的是图片二进制，所以这里只看「有没有 errcode」。
  record("getwxacodeunlimit", "ok", "接口可用（返回二维码图片）");
}
console.log("");

/* ------------------------------------------------------------------ */
/* 汇总                                                               */
/* ------------------------------------------------------------------ */

console.log("──────── 汇总 ────────");
const permanent = results.filter((r) => r.outcome === "ok" && r.label.includes("永久"));
const nfc = results.find((r) => r.label === "NFC 专用 Scheme");
console.log(`  永久有效的链接形式：${permanent.length ? permanent.map((r) => r.label).join("、") : "无"}`);
console.log(`  NFC 专用 Scheme：${nfc?.outcome === "ok" ? "可用" : "不可用"}`);
console.log("");
if (permanent.length) {
  console.log("  结论：可以把永久链接写进 NFC 标签，直接拉起小程序，不依赖 model_id。");
} else if (nfc?.outcome === "ok") {
  console.log("  结论：走官方 NFC Scheme（需要 model_id）。");
} else {
  console.log("  结论：标签里的链接无法长期拉起小程序，建议 NFC + 二维码并存，扫码兜底。");
}
console.log("");
