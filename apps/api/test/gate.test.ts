import assert from "node:assert/strict";
import test from "node:test";
import { decideGate } from "../src/gate.js";
import { describeIdentityProvider, readIdentityRequired } from "../src/server.js";

/* ------------------------------------------------------------------ */
/* 门禁判定                                                            */
/* ------------------------------------------------------------------ */

const request = (url: string, method = "GET") => ({ url, method });

test("门禁关闭时一律放行（仅本地调试用）", () => {
  const decision = decideGate(request("/api/items"), {
    enabled: false,
    isAuthenticated: false
  });
  assert.equal(decision.allowed, true);
});

test("门禁开启：未认证访问业务接口必须被拒", () => {
  for (const url of [
    "/api/items",
    "/api/items/demo-lost-card",
    "/api/items/statistics",
    "/api/claims"
  ]) {
    const decision = decideGate(request(url), {
      enabled: true,
      isAuthenticated: false
    });
    assert.equal(decision.allowed, false, `${url} 应当被拒绝`);
    assert.equal(decision.status, 401);
    assert.equal(decision.code, "IDENTITY_REQUIRED");
  }
});

test("门禁开启：已认证访问业务接口放行", () => {
  const decision = decideGate(request("/api/items"), {
    enabled: true,
    isAuthenticated: true
  });
  assert.equal(decision.allowed, true);
});

test("门禁开启：认证接口本身必须放行，否则永远登不进去", () => {
  for (const url of [
    "/api/auth/status",
    "/api/auth/login",
    "/api/auth/identity/start",
    "/api/auth/dev/complete?state=x&ticket=y",
    "/api/health"
  ]) {
    const decision = decideGate(request(url), {
      enabled: true,
      isAuthenticated: false
    });
    assert.equal(decision.allowed, true, `${url} 应当放行`);
  }
});

test("门禁开启：管理后台走自己的口令，不受访客门禁拦截", () => {
  // 否则会死锁：管理员还没登录清华身份，却看不到「请输入管理口令」这一步。
  const decision = decideGate(request("/api/admin/items"), {
    enabled: true,
    isAuthenticated: false
  });
  assert.equal(decision.allowed, true);
});

test("门禁开启：静态资源与图片放行，页面壳要先能加载出来", () => {
  for (const url of ["/", "/admin", "/assets/index.js", "/uploads/a.png"]) {
    const decision = decideGate(request(url), {
      enabled: true,
      isAuthenticated: false
    });
    assert.equal(decision.allowed, true, `${url} 应当放行`);
  }
});

test("未知的新接口默认受保护（默认拒绝，而不是默认放行）", () => {
  // 这条是在防「将来加接口忘了加鉴权」——那等于全库裸奔。
  const decision = decideGate(request("/api/some-future-endpoint"), {
    enabled: true,
    isAuthenticated: false
  });
  assert.equal(decision.allowed, false);
});

/* ------------------------------------------------------------------ */
/* 环境判定                                                            */
/* ------------------------------------------------------------------ */

test("门禁默认开启", () => {
  assert.equal(readIdentityRequired({}), true);
  assert.equal(readIdentityRequired({ IDENTITY_REQUIRED: "" }), true);
});

test("只有显式关闭才关闭门禁", () => {
  for (const value of ["0", "false", "FALSE", "no", "off", " off "]) {
    assert.equal(
      readIdentityRequired({ IDENTITY_REQUIRED: value }),
      false,
      `${value} 应当关闭门禁`
    );
  }
  // 拼错的值不应意外关闭门禁。
  for (const value of ["1", "true", "yes", "on", "fasle"]) {
    assert.equal(
      readIdentityRequired({ IDENTITY_REQUIRED: value }),
      true,
      `${value} 应当保持门禁开启`
    );
  }
});

test("状态说明能指出配置缺口", () => {
  const message = describeIdentityProvider(
    {
      name: "tsinghua-cas",
      configured: false,
      missing: ["THU_CAS_SERVICE（学校分配的 service 标识）"]
    },
    true
  );
  assert.match(message, /配置不完整/);
  assert.match(message, /THU_CAS_SERVICE/);

  // 已就绪但被显式关掉时要说清楚，避免误以为门禁在生效。
  const disabled = describeIdentityProvider(
    { name: "tsinghua-cas", configured: true, missing: [] },
    false
  );
  assert.match(disabled, /门禁当前已关闭/);

  // 开发身份要给出去风险的提示，不能让人以为在验真实校园身份。
  const dev = describeIdentityProvider(
    { name: "development", configured: true, missing: [] },
    true
  );
  assert.match(dev, /本地开发身份/);
});
