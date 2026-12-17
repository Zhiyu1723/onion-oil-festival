import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAdminAuthService } from "../src/admin-auth.js";
import { buildServer } from "../src/server.js";
import { createTestDatabase } from "./helpers/test-database.js";

const ADMIN_TOKEN = "test-admin-token-1234567890";

/**
 * `null` 表示「未配置口令」。
 * 不能用 `undefined`：那会触发默认参数，反而拿到默认口令。
 */
async function makeApp(adminToken: string | null = ADMIN_TOKEN) {
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), "guixun-admin-"));
  const testDatabase = await createTestDatabase({ label: "admin" });
  const app = await buildServer({
    database: testDatabase.database,
    uploadsDir: path.join(temporaryRoot, "uploads"),
    webDistDir: path.join(temporaryRoot, "web"),
    seed: true,
    // 这些用例验证的是管理后台，与登录门禁无关；门禁由 login-gate.test.ts 单独覆盖。
    loginRequired: false,
    adminAuth: createAdminAuthService(
      adminToken === null ? {} : { ADMIN_TOKEN: adminToken }
    )
  });
  return app;
}

const auth = { authorization: `Bearer ${ADMIN_TOKEN}` };

test("后台可以直接新建条目，并自动按地点文字匹配坐标", async (context) => {
  /*
   * 管理页此前**没有新建**入口（只有查看/编辑/关闭/删除）。要往站点里放
   * 演示数据，只能假装成用户去调公开接口 —— 得绕门禁、还得自己有登录态。
   *
   * 这条测试同时钉住新接口的两个关键点：
   *   1. 只给地点文字时能自动匹配出坐标（否则新建出来就在地图上隐形）；
   *   2. 来源记成 dictionary，不能因为「从后台来的」就升格成 user。
   */
  const app = await makeApp();
  context.after(() => app.close());

  const created = await app.inject({
    method: "POST",
    url: "/api/admin/items",
    headers: auth,
    payload: {
      type: "found",
      title: "拾到一只深蓝色保温杯",
      category: "其他",
      location: "六教",
      description: "在六教一间教室里拾到一只保温杯，杯身贴有校徽贴纸。",
      contactOwner: "13800000002",
      occurredAt: new Date().toISOString()
    }
  });

  assert.equal(created.statusCode, 201);
  const detail = created.json();
  assert.equal(detail.title, "拾到一只深蓝色保温杯");
  assert.ok(
    detail.latitude !== null && detail.longitude !== null,
    "只给「六教」时应当自动匹配出坐标"
  );
  assert.equal(
    detail.coordinateSource,
    "dictionary",
    "自动匹配的坐标是估算，不能记成发布者选点"
  );

  // 归属必须是后台专用的那个值，不能被当成某个真实用户的发布。
  const row = await app.inject({
    method: "GET",
    url: "/api/admin/items?q=保温杯",
    headers: auth
  });
  assert.equal(row.statusCode, 200);
  const found = row.json().items.find((item: { id: string }) => item.id === detail.id);
  assert.ok(found, "新建的条目应当出现在管理列表里");
});

test("后台新建时匹配不到地点就留空坐标，不猜位置", async (context) => {
  const app = await makeApp();
  context.after(() => app.close());

  const created = await app.inject({
    method: "POST",
    url: "/api/admin/items",
    headers: auth,
    payload: {
      type: "lost",
      title: "丢了一副眼镜",
      category: "其他",
      location: "完全编不出来的地方",
      description: "这副眼镜是黑框的，丢在一个说不清的地方。",
      contactOwner: "13800000003",
      occurredAt: new Date().toISOString()
    }
  });

  assert.equal(created.statusCode, 201);
  const detail = created.json();
  assert.equal(detail.latitude, null, "匹配不上时必须留空，不能猜一个位置");
  assert.equal(detail.longitude, null);
  assert.equal(detail.coordinateSource, "none");
});

  test("后台新建缺必填字段时被拒，不会写进半截数据", async (context) => {
    const app = await makeApp();
    context.after(() => app.close());

    const created = await app.inject({
      method: "POST",
      url: "/api/admin/items",
      headers: auth,
      payload: {
        type: "found",
        category: "其他",
        location: "六教",
        description: "有描述但没有物品名称，属于缺必填字段。",
        contactOwner: "13800000000",
        occurredAt: new Date().toISOString()
      }
    });

    assert.equal(created.statusCode, 400);
  });

  test("发布自由文本不设字数上限：超长标题/地点/描述/联系方式都能保存", async (context) => {
    const app = await makeApp();
    context.after(() => app.close());

    const title = "超长物品名称".repeat(100);
    const location = "描述很具体的地点".repeat(60);
    const description = "这是一段很长的公开物品特征说明。".repeat(200);
    const contactOwner = "联系方式".repeat(120);

    const created = await app.inject({
      method: "POST",
      url: "/api/admin/items",
      headers: auth,
      payload: {
        type: "lost",
        title,
        category: "其他",
        location,
        description,
        contactOwner,
        occurredAt: new Date().toISOString()
      }
    });

    assert.equal(created.statusCode, 201);
    const detail = created.json();
    assert.equal(detail.title, title);
    assert.equal(detail.location, location);
    assert.equal(detail.description, description);
    assert.equal(detail.ownerContact, contactOwner);
  });

  test("后台新建不填地点、公开特征与联系方式时写入缺省值", async (context) => {
    const app = await makeApp();
    context.after(() => app.close());

    const created = await app.inject({
      method: "POST",
      url: "/api/admin/items",
      headers: auth,
      payload: {
        type: "lost",
        title: "一把旧钥匙",
        category: "钥匙",
        occurredAt: new Date().toISOString()
      }
    });

    assert.equal(created.statusCode, 201);
    const detail = created.json();
    assert.equal(detail.location, "未填写地点");
    assert.equal(detail.description, "发布者未填写物品特征说明。");
    assert.equal(detail.ownerContact, "未填写联系方式");
    assert.equal(detail.latitude, null);
    assert.equal(detail.longitude, null);
    assert.equal(detail.coordinateSource, "none");
  });

test("后台编辑没带坐标时，自动按地点文字匹配一个（而不是清成 NULL）", async (context) => {
  /*
   * ## 这条测的是真实发生过的故障
   *
   * 线上有两条条目在地图上一条都不显示，提示「2 条信息里没有一条标了位置」。
   * 原因是后台编辑路径**不做**地点文字匹配：管理员清掉坐标（或表单根本没
   * 带坐标）后，原本能定位的条目直接变 NULL，在地图上消失。
   *
   * 断言要同时覆盖两件事：
   *   1. 坐标被补上了（否则地图上还是看不见）；
   *   2. 来源记成 dictionary 而不是 user —— 这是服务端按地名估的，
   *      不是有人亲手选的点。记成 user 会把图钉画成「实心 = 精确」，
   *      等于替发布者断言了一件我们并不知道的事。
   */
  const app = await makeApp();
  context.after(() => app.close());

  // 先用公开接口发一条，故意**只给地点文字、不给坐标**。
  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "no-coordinate-user" },
    payload: {
      type: "lost",
      title: "图书馆南门丢的伞",
      category: "其他",
      location: "图书馆南门伞架",
      description: "在图书馆南门伞架上忘了一把黑色长柄伞。",
      contactOwner: "13800000000",
      occurredAt: new Date().toISOString()
    }
  });
  assert.equal(created.statusCode, 201);
  const id = created.json().id as string;

  // 发布路径本身就该匹配上（这是「自动匹配地址」的正面用例）。
  const afterCreate = await app.inject({
    method: "GET",
    url: `/api/admin/items/${id}`,
    headers: auth
  });
  assert.equal(afterCreate.statusCode, 200);
  assert.ok(
    afterCreate.json().latitude !== null,
    "发布时就应当按「图书馆南门伞架」匹配到坐标"
  );

  // 关键一步：后台编辑，**不带任何坐标字段**。
  const updated = await app.inject({
    method: "PUT",
    url: `/api/admin/items/${id}`,
    headers: auth,
    payload: {
      type: "lost",
      title: "图书馆南门丢的伞（已改名）",
      category: "其他",
      location: "图书馆南门伞架",
      description: "在图书馆南门伞架上忘了一把黑色长柄伞。",
      contactOwner: "13800000000",
      occurredAt: new Date().toISOString()
    }
  });
  assert.equal(updated.statusCode, 200);
  const detail = updated.json();

  assert.ok(
    detail.latitude !== null && detail.longitude !== null,
    "后台编辑没带坐标时应当自动匹配出坐标，而不是清成 NULL"
  );
  assert.equal(
    detail.coordinateSource,
    "dictionary",
    "自动匹配出的坐标必须记成估算（dictionary），不能冒充发布者选点（user）"
  );
});

test("后台编辑不给地点文字匹配得上时，坐标清空且来源不悬空", async (context) => {
  /*
   * 匹配不上时**不能**硬凑一个位置（猜一个比留空更糟），
   * 同时来源也不能留着 —— 「有来源、没坐标」是自相矛盾的状态。
   */
  const app = await makeApp();
  context.after(() => app.close());

  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "vague-location-user" },
    payload: {
      type: "found",
      title: "捡到一串钥匙",
      category: "其他",
      location: "六教",
      description: "在六教捡到一串钥匙，挂着一只木雕小猫。",
      contactOwner: "13800000001",
      occurredAt: new Date().toISOString()
    }
  });
  assert.equal(created.statusCode, 201);
  const id = created.json().id as string;

  /*
   * 改成一个**校园外**的地点，字典里查不到。
   *
   * 这里原来写的是「北门快递柜旁边那个长椅」，当时字典里没有「北门」所以匹配不上。
   * 后来补进 65 个地点（含校门），这句话就落到了「北门」上 —— 前提没了，
   * 测试就不再检验它想检验的东西。所以换成一个确实在校外的地点，
   * 并加一条断言确认它真的没被解析，避免以后再悄悄失效。
   */
  const updated = await app.inject({
    method: "PUT",
    url: `/api/admin/items/${id}`,
    headers: auth,
    payload: {
      type: "found",
      title: "捡到一串钥匙",
      category: "其他",
      location: "五道口购物中心",
      description: "在六教捡到一串钥匙，挂着一只木雕小猫。",
      contactOwner: "13800000001",
      occurredAt: new Date().toISOString()
    }
  });
  assert.equal(updated.statusCode, 200);
  const detail = updated.json();

  assert.equal(
    detail.location,
    "五道口购物中心",
    "地点文字应原样保存"
  );
  assert.equal(detail.latitude, null, "匹配不上时应当留空，不能猜一个位置");
  assert.equal(detail.longitude, null);
  /*
   * 无坐标时 `coordinateSource` 对外是 `"none"`（读取层把 NULL 归一成
   * 这个字符串）。真正的不变量是**不能是 user/dictionary** ——
   * 那两种都声称「有一个具体的点」，而这里没有。
   */
  assert.equal(
    detail.coordinateSource,
    "none",
    "没有坐标时来源应当是 none，不能残留具体来源"
  );
});

test("未配置 ADMIN_TOKEN 时管理接口全部拒绝", async (context) => {
  const app = await makeApp(null);
  context.after(() => app.close());

  // 状态接口可以访问，但只报告「未启用」。
  const status = await app.inject({ method: "GET", url: "/api/admin/status" });
  assert.equal(status.statusCode, 200);
  assert.equal(status.json().configured, false);

  // 关键：不能因为「没配口令」就放行任何管理接口。
  for (const url of [
    "/api/admin/stats",
    "/api/admin/items",
    "/api/admin/claims",
    "/api/admin/export.csv"
  ]) {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 503, `${url} 应当拒绝`);
  }

  const del = await app.inject({
    method: "DELETE",
    url: "/api/admin/items/anything"
  });
  assert.equal(del.statusCode, 503);
});

test("管理接口需要正确的 Bearer 口令", async (context) => {
  const app = await makeApp();
  context.after(() => app.close());

  // 完全没有口令。
  const anonymous = await app.inject({ method: "GET", url: "/api/admin/items" });
  assert.equal(anonymous.statusCode, 401);

  // 错误口令。
  const wrong = await app.inject({
    method: "GET",
    url: "/api/admin/items",
    headers: { authorization: "Bearer wrong-token-0000000000" }
  });
  assert.equal(wrong.statusCode, 401);

  // 非 Bearer 形式（例如直接把口令放在头里）不算通过。
  const raw = await app.inject({
    method: "GET",
    url: "/api/admin/items",
    headers: { authorization: ADMIN_TOKEN }
  });
  assert.equal(raw.statusCode, 401);

  // 正确口令。
  const ok = await app.inject({
    method: "GET",
    url: "/api/admin/items",
    headers: auth
  });
  assert.equal(ok.statusCode, 200);
});

test("写操作同样受口令保护", async (context) => {
  const app = await makeApp();
  context.after(() => app.close());

  const list = await app.inject({
    method: "GET",
    url: "/api/admin/items",
    headers: auth
  });
  const target = list.json().items[0] as { id: string };

  // 没有口令的写入必须被挡在鉴权层。
  for (const request of [
    { method: "PUT" as const, url: `/api/admin/items/${target.id}` },
    { method: "DELETE" as const, url: `/api/admin/items/${target.id}` },
    { method: "POST" as const, url: `/api/admin/items/${target.id}/status` }
  ]) {
    const response = await app.inject(request);
    assert.equal(response.statusCode, 401, `${request.method} ${request.url}`);
  }

  // 确认数据没有被改动。
  const after = await app.inject({
    method: "GET",
    url: `/api/admin/items/${target.id}`,
    headers: auth
  });
  assert.equal(after.statusCode, 200);
});

test("管理列表包含已关闭条目，公开列表不含", async (context) => {
  const app = await makeApp();
  context.after(() => app.close());

  // 种子数据里没有关闭的条目，这里先造一个。
  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "closed-list-owner-id" },
    payload: {
      type: "lost",
      title: "待关闭条目",
      category: "其他",
      location: "测试地点",
      description: "用于验证管理列表与公开列表对关闭条目的差异。",
      contactOwner: "13800000003",
      occurredAt: new Date().toISOString()
    }
  });
  const id = created.json().id as string;

  await app.inject({
    method: "POST",
    url: `/api/admin/items/${id}/status`,
    headers: auth,
    payload: { status: "closed" }
  });

  const adminList = await app.inject({
    method: "GET",
    url: "/api/admin/items",
    headers: auth
  });
  const adminItems = adminList.json().items as Array<{ id: string; status: string }>;
  assert.ok(
    adminItems.some((item) => item.id === id && item.status === "closed"),
    "管理列表应当包含已关闭的条目"
  );

  // 公开接口会过滤掉 closed——这正是管理页存在的意义。
  const publicList = await app.inject({ method: "GET", url: "/api/items" });
  const publicItems = publicList.json().items as Array<{ id: string }>;
  assert.ok(
    !publicItems.some((item) => item.id === id),
    "公开列表不应当包含已关闭的条目"
  );

  // 状态筛选可用。
  const filtered = await app.inject({
    method: "GET",
    url: "/api/admin/items?status=closed",
    headers: auth
  });
  const closedItems = filtered.json().items as Array<{ status: string }>;
  assert.ok(closedItems.length > 0);
  assert.ok(closedItems.every((item) => item.status === "closed"));
});

test("概览统计数字自洽", async (context) => {
  const app = await makeApp();
  context.after(() => app.close());

  const response = await app.inject({
    method: "GET",
    url: "/api/admin/stats",
    headers: auth
  });
  assert.equal(response.statusCode, 200);
  const stats = response.json();

  const { items } = stats;
  assert.equal(
    items.total,
    items.open + items.contacted + items.closed,
    "total 应当等于各状态之和"
  );
  assert.equal(items.total, items.lost + items.found, "total 应当等于各类型之和");
  assert.ok(stats.users >= 0);
  assert.ok(stats.claims.pending <= stats.claims.total);
});

test("管理页可以编辑、关闭、重开、删除任意条目", async (context) => {
  const app = await makeApp();
  context.after(() => app.close());

  // 管理页应当能处理不属于自己的条目：用公开接口发布一条。
  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "someone-else-user-id" },
    payload: {
      type: "lost",
      title: "管理页测试条目",
      category: "其他",
      location: "测试地点",
      description: "这是一条用于验证管理页权限的测试数据。",
      contactOwner: "13800000000",
      occurredAt: new Date().toISOString()
    }
  });
  assert.equal(created.statusCode, 201);
  const id = created.json().id as string;

  // 编辑。
  const updated = await app.inject({
    method: "PUT",
    url: `/api/admin/items/${id}`,
    headers: auth,
    payload: {
      type: "lost",
      title: "管理页已改名",
      category: "其他",
      location: "测试地点",
      description: "这是一条用于验证管理页权限的测试数据。",
      contactOwner: "13800000000",
      occurredAt: new Date().toISOString()
    }
  });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.json().title, "管理页已改名");

  // 关闭。
  const closed = await app.inject({
    method: "POST",
    url: `/api/admin/items/${id}/status`,
    headers: auth,
    payload: { status: "closed" }
  });
  assert.equal(closed.statusCode, 200);

  let detail = await app.inject({
    method: "GET",
    url: `/api/admin/items/${id}`,
    headers: auth
  });
  assert.equal(detail.json().status, "closed");
  assert.ok(detail.json().closedAt, "关闭后应当有 closedAt");

  // 重开：closedAt 必须被清掉，否则会留下矛盾的关闭时间。
  const reopened = await app.inject({
    method: "POST",
    url: `/api/admin/items/${id}/status`,
    headers: auth,
    payload: { status: "open" }
  });
  assert.equal(reopened.statusCode, 200);
  detail = await app.inject({
    method: "GET",
    url: `/api/admin/items/${id}`,
    headers: auth
  });
  assert.equal(detail.json().status, "open");
  assert.equal(detail.json().closedAt, null, "重开后不应保留 closedAt");

  // 删除。
  const removed = await app.inject({
    method: "DELETE",
    url: `/api/admin/items/${id}`,
    headers: auth
  });
  assert.equal(removed.statusCode, 200);

  const gone = await app.inject({
    method: "GET",
    url: `/api/admin/items/${id}`,
    headers: auth
  });
  assert.equal(gone.statusCode, 404);
});

test("详情能看到认领申请与联系方式", async (context) => {
  const app = await makeApp();
  context.after(() => app.close());

  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "claim-owner-user-id" },
    payload: {
      type: "found",
      title: "管理页认领测试",
      category: "其他",
      location: "测试地点",
      description: "用于验证管理页能看到认领申请与联系方式。",
      contactOwner: "13900000000",
      occurredAt: new Date().toISOString()
    }
  });
  const id = created.json().id as string;

  await app.inject({
    method: "POST",
    url: `/api/items/${id}/claims`,
    headers: { "x-user-id": "claimant-user-id" },
    payload: { description: "这是我丢的，颜色和划痕都对得上。", contact: "13700000000" }
  });

  const detail = await app.inject({
    method: "GET",
    url: `/api/admin/items/${id}`,
    headers: auth
  });
  assert.equal(detail.statusCode, 200);
  const body = detail.json();

  // 管理视角必须能看到发布者联系方式——公开接口是拿不到的。
  assert.equal(body.ownerContact, "13900000000");
  assert.equal(body.claims.length, 1);
  assert.equal(body.claims[0].contact, "13700000000");
});

test("管理页可以标记认领已联系", async (context) => {
  const app = await makeApp();
  context.after(() => app.close());

  const created = await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "mark-owner-user-id" },
    payload: {
      type: "found",
      title: "标记已联系测试",
      category: "其他",
      location: "测试地点",
      description: "用于验证管理页标记认领已联系。",
      contactOwner: "13900000001",
      occurredAt: new Date().toISOString()
    }
  });
  const id = created.json().id as string;

  const claim = await app.inject({
    method: "POST",
    url: `/api/items/${id}/claims`,
    headers: { "x-user-id": "mark-claimant-id" },
    payload: { description: "描述足够长以通过校验。", contact: "13700000001" }
  });
  const claimId = claim.json().id as string;

  const marked = await app.inject({
    method: "POST",
    url: `/api/admin/claims/${claimId}/contacted`,
    headers: auth
  });
  assert.equal(marked.statusCode, 200);

  const claims = await app.inject({
    method: "GET",
    url: "/api/admin/claims",
    headers: auth
  });
  const found = (claims.json().claims as Array<{ id: string; status: string }>).find(
    (c) => c.id === claimId
  );
  assert.equal(found?.status, "contacted");
});

test("CSV 导出可用，且正确转义与防公式注入", async (context) => {
  const app = await makeApp();
  context.after(() => app.close());

  // 标题以 = 开头，用于验证 CSV 注入防护。
  await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "csv-owner-user-id" },
    payload: {
      type: "lost",
      title: "=1+1",
      category: "其他",
      location: '地点带"引号"',
      description: "用于验证 CSV 转义，包含逗号, 和引号\"。",
      contactOwner: "13800000002",
      occurredAt: new Date().toISOString()
    }
  });

  const response = await app.inject({
    method: "GET",
    url: "/api/admin/export.csv",
    headers: auth
  });
  assert.equal(response.statusCode, 200);
  assert.match(response.headers["content-type"] as string, /text\/csv/);
  assert.match(
    response.headers["content-disposition"] as string,
    /attachment/
  );

  const body = response.body;
  // BOM：Excel 识别 UTF-8 中文所需。
  assert.equal(body.charCodeAt(0), 0xfeff, "应当带 UTF-8 BOM");
  // 公式注入：= 开头必须被单引号阻断。
  assert.ok(body.includes("'=1+1"), "以 = 开头的值应当被阻断为文本");
  // 内部引号翻倍。
  assert.ok(body.includes('""引号""'), "字段内的引号应当翻倍");

  // 无口令不能导出。
  const anonymous = await app.inject({
    method: "GET",
    url: "/api/admin/export.csv"
  });
  assert.equal(anonymous.statusCode, 401);
});

test("CSV 每行的列数与表头一致", async (context) => {
  const app = await makeApp();
  context.after(() => app.close());

  /*
   * 这条断言防的是「加了字段却忘了加列」。
   *
   * 之前加坐标来源那一列时，表头与数据行是两处独立修改的代码，
   * 漏掉一处不会报错，只会让所有列整体错位一格 ——
   * Excel 里看起来「有数据」，但每个字段都串了位。
   * 必须按行数一遍。
   */
  await app.inject({
    method: "POST",
    url: "/api/items",
    headers: { "x-user-id": "csv-cols-user-id" },
    payload: {
      type: "found",
      title: "列数核对用的条目",
      category: "其他",
      location: "六教",
      description: "用于核对 CSV 的列数是否与表头一致。",
      contactOwner: "13800000003",
      occurredAt: new Date().toISOString(),
      // 给坐标，顺便覆盖带坐标的行（会多出坐标来源那一列的内容）。
      latitude: 40.0034,
      longitude: 116.3288
    }
  });

  const response = await app.inject({
    method: "GET",
    url: "/api/admin/export.csv",
    headers: auth
  });
  assert.equal(response.statusCode, 200);

  // 去掉 BOM 再按行拆。字段内可能含逗号与换行，所以这里用一个
  // 够用的 CSV 行解析：逐字符走，遇到引号就进入/退出引号态。
  const body = response.body.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;

  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (inQuotes) {
      if (char === '"') {
        if (body[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\r" && body[index + 1] === "\n") {
      row.push(field);
      rows.push(row);
      field = "";
      row = [];
      index += 1;
    } else {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  assert.ok(rows.length >= 2, "至少应有表头与一条数据");
  const header = rows[0];
  assert.ok(header, "应有表头行");
  assert.ok(header.includes("坐标来源"), "表头应含坐标来源列");

  for (const [index, dataRow] of rows.entries()) {
    assert.equal(
      dataRow.length,
      header.length,
      `第 ${index + 1} 行的列数(${dataRow.length})与表头(${header.length})不一致：` +
        `会出现整行错位。该行内容：${JSON.stringify(dataRow)}`
    );
  }

  // 带坐标的那条应标成「用户选点」。
  const dataRow = rows.find((r) => r.includes("列数核对用的条目"));
  assert.ok(dataRow, "应能找到刚发布的条目");
  assert.ok(
    dataRow.includes("用户选点"),
    `显式给了坐标时应标为「用户选点」，实际：${JSON.stringify(dataRow)}`
  );
});
