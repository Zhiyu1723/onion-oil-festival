import assert from "node:assert/strict";
import test from "node:test";
import {
  createAdminAuthService,
  generateAdminToken,
  readAdminToken
} from "../src/admin-auth.js";

const TOKEN = "a-sufficiently-long-admin-token";

test("未配置 ADMIN_TOKEN 时不开放管理页", () => {
  const auth = createAdminAuthService({});
  assert.equal(auth.configured, false);
  // 关键：不能因为「没配口令」就放行——必须一律拒绝。
  assert.equal(auth.verify(""), false);
  assert.equal(auth.verify("anything"), false);
  assert.equal(auth.verify(undefined), false);
});

test("口令过短视为未配置", () => {
  // 短口令在局域网内很容易被猜中，宁可当作没配。
  const auth = createAdminAuthService({ ADMIN_TOKEN: "short" });
  assert.equal(auth.configured, false);
  assert.equal(auth.verify("short"), false);
});

test("正确口令通过，错误口令不通过", () => {
  const auth = createAdminAuthService({ ADMIN_TOKEN: TOKEN });
  assert.equal(auth.configured, true);
  assert.equal(auth.verify(TOKEN), true);
  assert.equal(auth.verify("wrong-token-here"), false);
  assert.equal(auth.verify(""), false);
  assert.equal(auth.verify(null), false);
  assert.equal(auth.verify(undefined), false);
});

test("口令前后空白会被忽略（方便写在 .env 里）", () => {
  const auth = createAdminAuthService({ ADMIN_TOKEN: `  ${TOKEN}  ` });
  assert.equal(auth.configured, true);
  assert.equal(auth.verify(TOKEN), true);
});

test("长度不同不应因为比长度而抛错", () => {
  const auth = createAdminAuthService({ ADMIN_TOKEN: TOKEN });
  // timingSafeEqual 长度不等会抛错，实现必须先挡掉。
  assert.doesNotThrow(() => auth.verify("x"));
  assert.doesNotThrow(() => auth.verify(TOKEN + TOKEN));
});

test("生成的口令足够长且每次不同", () => {
  const a = generateAdminToken();
  const b = generateAdminToken();
  assert.notEqual(a, b);
  assert.ok(a.length >= 32, `生成的口令太短：${a.length}`);
  // 生成的口令必须能通过自己的校验。
  const auth = createAdminAuthService({ ADMIN_TOKEN: a });
  assert.equal(auth.verify(a), true);
});

test("readAdminToken 只接受 Bearer 形式", () => {
  assert.equal(readAdminToken({ authorization: `Bearer ${TOKEN}` }), TOKEN);
  assert.equal(readAdminToken({ authorization: "Bearer   " }), null);
  assert.equal(readAdminToken({ authorization: TOKEN }), null);
  assert.equal(readAdminToken({ authorization: 123 }), null);
  assert.equal(readAdminToken({}), null);
});
