// 真机/上线前的人工冒烟检查：编辑、删除与联系方式可见性。
// 需要 API 已在 http://127.0.0.1:3001 上运行。
const BASE = process.env.API_BASE ?? "http://127.0.0.1:3001";

let failures = 0;

function check(label, actual, expected) {
  const ok = actual === expected;
  if (!ok) {
    failures += 1;
  }
  console.log(
    `${ok ? "  OK  " : "  FAIL"} ${label}: ${JSON.stringify(actual)}${
      ok ? "" : ` (期望 ${JSON.stringify(expected)})`
    }`
  );
}

async function call(path, { method = "GET", token, body } = {}) {
  // 只在真的有请求体时才声明 content-type，
  // 这与小程序的 wx.request 行为一致：DELETE 不带 body。
  const headers = {};
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }

  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }
  return { status: response.status, payload };
}

async function login(anonymousId) {
  const result = await call("/api/auth/login", {
    method: "POST",
    body: { code: `code-${anonymousId}`, anonymousId }
  });
  if (result.status !== 200) {
    throw new Error(`登录失败: ${JSON.stringify(result.payload)}`);
  }
  return result.payload.token;
}

const ownerToken = await login("smoke-owner-00000001");
const otherToken = await login("smoke-other-00000001");

console.log("1) 发布者创建信息（含私密联系方式）");
const created = await call("/api/items", {
  method: "POST",
  token: ownerToken,
  body: {
    type: "lost",
    title: "冒烟检查用物品",
    category: "电子设备",
    location: "三教 101",
    occurredAt: new Date().toISOString(),
    description: "这是一条用于验证编辑与删除接口的公开描述文字。",
    contactOwner: "13511112222",
    imageUrls: []
  }
});
check("创建状态码", created.status, 201);
const itemId = created.payload.id;
check("发布者从创建响应拿到联系方式", created.payload.ownerContact, "13511112222");

console.log("\n2) 联系方式可见性");
const asOwner = await call(`/api/items/${itemId}`, { token: ownerToken });
check("发布者 isOwner", asOwner.payload.isOwner, true);
check("发布者看到联系方式", asOwner.payload.ownerContact, "13511112222");

const asOther = await call(`/api/items/${itemId}`, { token: otherToken });
check("他人 isOwner", asOther.payload.isOwner, false);
check("他人看不到联系方式", asOther.payload.ownerContact, null);

const asAnon = await call(`/api/items/${itemId}`);
/*
 * 匿名访问的预期**取决于登录门禁**（.env 的 LOGIN_REQUIRED，默认开启）。
 *
 * 门禁开启时匿名请求会在鉴权层就被 401 挡住，根本读不到 `isOwner`；
 * 这个脚本原先写死期望「匿名能看到 isOwner=false」，于是门禁一开就恒报失败 ——
 * 把「配置变了」误报成「功能坏了」，比不检查更糟。所以两种结果都接受，
 * 但要求各自自洽：要么被挡住，要么真的看不到联系方式。
 */
if (asAnon.status === 401) {
  check("匿名被登录门禁拦住（LOGIN_REQUIRED=1）", 401, 401);
} else {
  check("匿名 isOwner", asAnon.payload.isOwner, false);
  check("匿名看不到联系方式", asAnon.payload.ownerContact, null);
}

console.log("\n3) 权限：非发布者不能改");
const forbiddenEdit = await call(`/api/items/${itemId}`, {
  method: "PUT",
  token: otherToken,
  body: {
    type: "found",
    title: "被他人篡改的名称",
    category: "书籍资料",
    location: "四教 202",
    occurredAt: new Date().toISOString(),
    description: "非发布者尝试修改这段描述，应当被服务端拒绝。",
    contactOwner: "13533334444",
    imageUrls: []
  }
});
check("非发布者编辑状态码", forbiddenEdit.status, 403);

const forbiddenDelete = await call(`/api/items/${itemId}`, {
  method: "DELETE",
  token: otherToken
});
check("非发布者删除状态码", forbiddenDelete.status, 403);

console.log("\n4) 发布者编辑");
const updated = await call(`/api/items/${itemId}`, {
  method: "PUT",
  token: ownerToken,
  body: {
    type: "found",
    title: "冒烟检查后的名称",
    category: "书籍资料",
    location: "四教 202",
    occurredAt: new Date().toISOString(),
    description: "这是编辑之后的公开描述文字，用于确认字段已全部更新。",
    contactOwner: "13533334444",
    imageUrls: []
  }
});
check("编辑状态码", updated.status, 200);
check("标题已更新", updated.payload.title, "冒烟检查后的名称");
check("类型已更新", updated.payload.type, "found");
check("类别已更新", updated.payload.category, "书籍资料");
check("地点已更新", updated.payload.location, "四教 202");
check("联系方式已更新", updated.payload.ownerContact, "13533334444");

console.log("\n5) 发布者删除");
const deleted = await call(`/api/items/${itemId}`, {
  method: "DELETE",
  token: ownerToken
});
check("删除状态码", deleted.status, 200);
const afterDelete = await call(`/api/items/${itemId}`, { token: ownerToken });
check("删除后详情返回 404", afterDelete.status, 404);
const repeatDelete = await call(`/api/items/${itemId}`, {
  method: "DELETE",
  token: ownerToken
});
check("重复删除返回 404 而非 500", repeatDelete.status, 404);

console.log(
  `\n${failures === 0 ? "全部通过" : `${failures} 项未通过`}`
);
process.exitCode = failures === 0 ? 0 : 1;
