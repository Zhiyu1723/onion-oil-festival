import assert from "node:assert/strict";
import test from "node:test";
import {
  createDevIdentityProvider,
  createIdentityProvider,
  createTsinghuaCasProvider,
  identityOpenId,
  resolveIdentityProviderName
} from "../src/identity.js";

/* ------------------------------------------------------------------ */
/* 提供者选择                                                          */
/* ------------------------------------------------------------------ */

test("默认使用本地开发身份，避免在拿到学校授权前就启用真实认证", () => {
  assert.equal(resolveIdentityProviderName({}), "development");
  // 拼错的值也回落到开发身份，而不是静默启用某个真实提供者。
  assert.equal(resolveIdentityProviderName({ IDENTITY_PROVIDER: "tsinghau" }), "development");
  assert.equal(
    resolveIdentityProviderName({ IDENTITY_PROVIDER: "tsinghua-cas" }),
    "tsinghua-cas"
  );
  assert.equal(createIdentityProvider({}).name, "development");
});

/* ------------------------------------------------------------------ */
/* 本地开发身份                                                        */
/* ------------------------------------------------------------------ */

test("开发身份：签发的票据能验证通过", async () => {
  const provider = createDevIdentityProvider({}, () => 1_000);
  const start = await provider.begin({ returnUrl: "/" });
  assert.equal(start.kind, "redirect");
  if (start.kind !== "redirect") return;

  assert.ok(start.state, "必须带 state 用于防 CSRF");

  // 从跳转地址里取出 ticket，模拟「回调带回票据」。
  const ticket = new URL(start.url, "http://localhost").searchParams.get("ticket");
  assert.ok(ticket);

  const identity = await provider.complete({ state: start.state, ticket });
  assert.equal(identity.provider, "development");
  assert.ok(identity.subject);
  assert.equal(identity.openid, identityOpenId("development", identity.subject));
});

test("开发身份：伪造的票据必须被拒绝", async () => {
  const provider = createDevIdentityProvider({}, () => 1_000);
  const start = await provider.begin({ returnUrl: "/" });
  if (start.kind !== "redirect") throw new Error("应当返回重定向");

  await assert.rejects(
    () => provider.complete({ state: start.state, ticket: "forged-ticket" }),
    /校验失败/
  );
});

test("开发身份：同一个 state 不能用两次", async () => {
  const provider = createDevIdentityProvider({}, () => 1_000);
  const start = await provider.begin({ returnUrl: "/" });
  if (start.kind !== "redirect") throw new Error("应当返回重定向");
  const ticket = new URL(start.url, "http://localhost").searchParams.get("ticket");
  assert.ok(ticket);

  await provider.complete({ state: start.state, ticket });
  // 二次使用必须失败，否则票据可以被重放。
  await assert.rejects(() => provider.complete({ state: start.state, ticket }), /失效/);
});

test("开发身份：过期的 state 必须被拒绝", async () => {
  let clock = 0;
  const provider = createDevIdentityProvider({}, () => clock);
  const start = await provider.begin({ returnUrl: "/" });
  if (start.kind !== "redirect") throw new Error("应当返回重定向");
  const ticket = new URL(start.url, "http://localhost").searchParams.get("ticket");
  assert.ok(ticket);

  // 越过 10 分钟时效。
  clock = 11 * 60_000;
  await assert.rejects(
    () => provider.complete({ state: start.state, ticket }),
    /失效/
  );
});

test("开发身份：不同 state 的票据不能串用", async () => {
  const provider = createDevIdentityProvider({}, () => 1_000);
  const first = await provider.begin({ returnUrl: "/" });
  const second = await provider.begin({ returnUrl: "/" });
  if (first.kind !== "redirect" || second.kind !== "redirect") {
    throw new Error("应当返回重定向");
  }

  const ticketFromFirst = new URL(first.url, "http://localhost").searchParams.get("ticket");
  assert.ok(ticketFromFirst);

  await assert.rejects(
    () => provider.complete({ state: second.state, ticket: ticketFromFirst }),
    /校验失败/
  );
});

/* ------------------------------------------------------------------ */
/* 清华 CAS 适配器                                                     */
/* ------------------------------------------------------------------ */

test("清华适配器：缺配置时标记未就绪并拒绝发起登录", async () => {
  const provider = createTsinghuaCasProvider({});
  assert.equal(provider.configured, false);
  assert.equal(provider.name, "tsinghua-cas");
  assert.ok(provider.missing.some((item) => item.includes("THU_CAS_SERVICE")));
  assert.ok(provider.missing.some((item) => item.includes("THU_CAS_CALLBACK_URL")));

  // 关键：配置不全时必须报错，绝不能退化成「送到某个地址让用户输密码」。
  await assert.rejects(() => provider.begin({ returnUrl: "/" }), /尚未配置完整/);
  await assert.rejects(
    () => provider.complete({ state: "s", ticket: "t" }),
    /尚未配置完整/
  );
});

test("清华适配器：配置齐全时跳转到学校托管的登录页", async () => {
  const provider = createTsinghuaCasProvider({
    THU_CAS_SERVICE: "lost-and-found",
    THU_CAS_CALLBACK_URL: "https://example.edu/api/auth/callback"
  });
  assert.equal(provider.configured, true);

  const start = await provider.begin({ returnUrl: "/" });
  assert.equal(start.kind, "redirect");
  if (start.kind !== "redirect") return;

  const target = new URL(start.url);
  // 必须指向学校，而不是我们自己的页面。
  assert.equal(target.host, "auth.tsinghua.edu.cn");
  assert.equal(target.pathname, "/cas/login");
  // service 必须带上 state，回调时才能确认是我们发起的流程。
  const service = target.searchParams.get("service");
  assert.ok(service, "service 参数不能为空");
  assert.ok(service.startsWith("https://example.edu/api/auth/callback"));
  assert.ok(service.includes(`state=${start.state}`));
});

test("清华适配器：校验通过的票据返回学工号", async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<cas:serviceResponse xmlns:cas="http://www.yale.edu/tp/cas">
  <cas:authenticationSuccess>
    <cas:user>2021001234</cas:user>
  </cas:authenticationSuccess>
</cas:serviceResponse>`;

  let requested = "";
  const provider = createTsinghuaCasProvider(
    {
      THU_CAS_SERVICE: "lost-and-found",
      THU_CAS_CALLBACK_URL: "https://example.edu/api/auth/callback"
    },
    (async (url: string) => {
      requested = String(url);
      return {
        ok: true,
        status: 200,
        text: async () => xml
      };
    }) as unknown as typeof fetch
  );

  const identity = await provider.complete({ state: "s", ticket: "ST-abc" });
  assert.equal(identity.subject, "2021001234");
  assert.equal(identity.provider, "tsinghua-cas");
  assert.equal(identity.openid, "tsinghua-cas:2021001234");

  // 校验请求必须打到学校的 serviceValidate，并带上票据。
  assert.ok(requested.includes("/cas/serviceValidate"));
  assert.ok(requested.includes("ticket=ST-abc"));
  // service 必须用登记值，不能被调用方改成别的地址。
  assert.ok(requested.includes(encodeURIComponent("https://example.edu/api/auth/callback")));
});

test("清华适配器：认证失败响应必须报错，不能当成登录成功", async () => {
  const xml = `<cas:serviceResponse xmlns:cas="http://www.yale.edu/tp/cas">
  <cas:authenticationFailure code="INVALID_TICKET">Ticket 无效</cas:authenticationFailure>
</cas:serviceResponse>`;

  const provider = createTsinghuaCasProvider(
    {
      THU_CAS_SERVICE: "lost-and-found",
      THU_CAS_CALLBACK_URL: "https://example.edu/api/auth/callback"
    },
    (async () => ({ ok: true, status: 200, text: async () => xml })) as unknown as typeof fetch
  );

  await assert.rejects(() => provider.complete({ state: "s", ticket: "ST-bad" }), /未通过/);
});

test("清华适配器：解析不出用户时应失败，而不是放行", async () => {
  // 这是最危险的一类响应：既不成功也不失败，只是没有 cas:user。
  const xml = `<cas:serviceResponse xmlns:cas="http://www.yale.edu/tp/cas"></cas:serviceResponse>`;

  const provider = createTsinghuaCasProvider(
    {
      THU_CAS_SERVICE: "lost-and-found",
      THU_CAS_CALLBACK_URL: "https://example.edu/api/auth/callback"
    },
    (async () => ({ ok: true, status: 200, text: async () => xml })) as unknown as typeof fetch
  );

  await assert.rejects(
    () => provider.complete({ state: "s", ticket: "ST-empty" }),
    /没有可识别的用户标识/
  );
});

test("清华适配器：校验请求失败时不放行", async () => {
  const provider = createTsinghuaCasProvider(
    {
      THU_CAS_SERVICE: "lost-and-found",
      THU_CAS_CALLBACK_URL: "https://example.edu/api/auth/callback"
    },
    (async () => ({ ok: false, status: 502, text: async () => "" })) as unknown as typeof fetch
  );

  await assert.rejects(() => provider.complete({ state: "s", ticket: "ST-x" }), /HTTP 502/);
});
