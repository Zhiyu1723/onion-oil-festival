/**
 * 在微信开发者工具的自动化环境里真正「跑」一遍小程序。
 *
 * 这补上了静态校验完全覆盖不到的部分：在真实运行环境里执行代码、调用 wx API、
 * 真实发起网络请求、读取真实页面数据、抓取真实渲染画面。
 *
 * 前置条件：
 *   1. 开发者工具已开启「服务端口」（设置 → 安全设置）
 *   2. 已启动自动化：npm run wechat:auto
 *
 * 用法：
 *   node scripts/wechat-runtime-check.mjs
 *   node scripts/wechat-runtime-check.mjs --shot runtime.png
 *
 * 关于协议：这套自动化接口只实现了很少的方法。经实测可用的是
 *   App.getPageStack / App.getCurrentPage / App.captureScreenshot / App.enableLog
 *   App.callWxMethod({method,args:[对象]})   ← 导航与 wx API 都走它
 *   Page.getData / Page.setData / Page.getElement
 * 而 App.navigateTo / App.reLaunch / Page.callMethod 均未实现，不能使用。
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const AUTO_PORT = Number(option("--auto-port") ?? 9420);
const SHOT_PATH = option("--shot");
const endpoint = `ws://127.0.0.1:${AUTO_PORT}`;
const TIMEOUT = 25000;

/**
 * 取小程序当前配置的 API 地址（也就是真机会用的地址）。
 *
 * 优先读 `config.local.ts` 里由 `npm run miniapp:lan` 写入的局域网地址；
 * 没有则回落到开发版默认的回环地址。写链路检查会打这个地址，
 * 因此只要配置成局域网，检查就同时验证了「真机将要走的那条路」。
 */
function configuredApiBaseUrl() {
  const localPath = path.resolve(
    import.meta.dirname,
    "../apps/miniapp/miniprogram/config.local.ts"
  );
  try {
    const source = readFileSync(localPath, "utf8");
    const match = source.match(
      /export\s+const\s+localApiBaseUrl\s*=\s*["']([^"']+)["']/
    );
    const value = match?.[1]?.trim();
    if (value) {
      return value.replace(/\/+$/, "");
    }
  } catch {
    // 没有 config.local.ts 时使用回环地址。
  }
  return "http://127.0.0.1:3001";
}

function connect() {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    const timer = setTimeout(
      () => reject(new Error(`连接 ${endpoint} 超时`)),
      TIMEOUT
    );
    socket.addEventListener("open", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error(`无法连接 ${endpoint}`));
    });
  });
}

function createClient(socket) {
  let nextId = 1;
  const pending = new Map();

  socket.addEventListener("message", (event) => {
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }
    const resolver = pending.get(payload.id);
    if (resolver) {
      pending.delete(payload.id);
      resolver(payload);
    }
  });

  function call(method, params = {}, timeout = TIMEOUT) {
    const id = nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ timeout: true });
      }, timeout);
      pending.set(id, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  return { call };
}

const results = [];

/**
 * 所有被 `record` 用过的断言名。
 *
 * 为什么需要它：`WRITE_CHECKS` 那份「跳过名单」是**按名字**去匹配断言结果的，
 * 而名字是手写的字符串。曾经出现过这样的情况：断言被改名（`…均为 null` →
 * `…均为空`），但跳过名单里还是旧名 —— 于是那条被跳过的检查既没进结果、
 * 也没报错，最终的「N 项未通过」里凭空少了一项，而打印出来的失败原因
 * 还指向另一条断言。查起来会以为是业务缺陷。
 *
 * 下面在脚本结尾用这份集合校验名单，名字对不上就明确报出来。
 */
const recordedNames = new Set();

function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  recordedNames.add(name);
  console.log(
    `  ${ok ? "OK  " : "FAIL"}  ${name}${detail ? `\n         ${detail}` : ""}`
  );
}

/**
 * 记录一项「确实没验证」，但原因不是缺陷。
 *
 * 主要用于服务端限流：创建条目限制为每个用户 10 分钟 6 次，
 * 因此短时间内反复运行本脚本会撞上 429。被限流恰恰说明限流生效，
 * 不应报成失败，否则这个检查会变成不可信的噪声。
 */
function skip(name, detail = "") {
  results.push({ name, ok: true, skipped: true, detail });
  // 跳过也要登记名字：否则结尾的自检会把「本轮确实是跳过的」误判成
  // 「名字写错了」，把一次正常的限流报成脚本缺陷。
  recordedNames.add(name);
  console.log(`  SKIP  ${name}${detail ? `\n         ${detail}` : ""}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  console.log(`连接自动化接口 ${endpoint} …\n`);
  const socket = await connect();
  const { call } = createClient(socket);
  const value = (payload) => payload.result;
  const failedCall = (payload) => Boolean(payload.timeout || payload.error);

  /** 在真实运行环境里调用 wx API。注意必须传对象参数，传字符串会失败。 */
  async function callWx(method, args = []) {
    return call("App.callWxMethod", { method, args });
  }

  /** 用 wx.reLaunch 打开指定页面并等待渲染。 */
  async function openPage(url, waitMs = 3500) {
    const current = await call("App.getCurrentPage");
    const route = String(value(current)?.route ?? "");
    if (!route.endsWith(url)) {
      await callWx("reLaunch", [{ url }]);
      await sleep(waitMs);
    }
    const after = await call("App.getCurrentPage");
    return {
      pageId: value(after)?.pageId,
      route: value(after)?.route
    };
  }

  async function readPageData(pageId) {
    return value(await call("Page.getData", { pageId }))?.data ?? {};
  }

  try {
    // ---- 1. 运行环境 ----
    const stack = await call("App.getPageStack");
    const pages = value(stack)?.pageStack ?? [];
    record(
      "小程序已在真实运行环境中启动",
      pages.length > 0,
      pages.map((page) => page.route).join(" → ") || "页面栈为空"
    );

    // ---- 2. wx.login 在真实环境可用（生产身份链路的前提）----
    const login = await callWx("login");
    const loginCode = value(login)?.result?.code;
    record(
      "wx.login 可获取到 code（真实微信登录前提）",
      Boolean(loginCode),
      loginCode
        ? `code 长度 ${String(loginCode).length}（未打印内容）`
        : JSON.stringify(login).slice(0, 120)
    );

    // ---- 3. 首页：真实网络请求 ----
    const home = await openPage("/pages/home/index");
    const homeData = await readPageData(home.pageId);
    const items = Array.isArray(homeData.items) ? homeData.items : [];
    record(
      "首页真实请求到信息列表（客户端 → API 打通）",
      items.length > 0,
      `items=${items.length}，类别=${homeData.categories?.length ?? 0}，首条="${items[0]?.title ?? items[0]?.id ?? ""}"`
    );
    record(
      "首页无错误状态",
      !homeData.error,
      homeData.error ? String(homeData.error) : `total=${homeData.total}，matchLabel=${homeData.matchLabel}`
    );

    // ---- 4. 页面结构真的渲染出来了 ----
    const element = await call("Page.getElement", {
      pageId: home.pageId,
      selector: "view"
    });
    record(
      "首页真实渲染出页面结构",
      Boolean(value(element)?.elementId),
      value(element) ? `首个节点 <${value(element).tagName}>` : "取不到节点"
    );

    // ---- 5. 直接对 API 发一次真实请求，确认地址与协议 ----
    const health = await callWx("request", [
      {
        url: "http://127.0.0.1:3001/api/health",
        method: "GET"
      }
    ]);
    const healthStatus = value(health)?.result?.statusCode;
    record(
      "运行环境可直连后端 API",
      healthStatus === 200,
      healthStatus
        ? `GET /api/health → ${healthStatus}`
        : JSON.stringify(health).slice(0, 140)
    );

    // ---- 6. 三个页面都能打开 ----
    for (const [url, label] of [
      ["/pages/me/index", "我的"],
      ["/pages/publish/index", "发布"]
    ]) {
      const page = await openPage(url);
      const data = await readPageData(page.pageId);
      const keys = Object.keys(data);
      record(
        `「${label}」页面可打开并载入数据`,
        String(page.route ?? "").endsWith(url) && keys.length > 0,
        `路由=${page.route ?? "?"}，字段=${keys.slice(0, 8).join("、") || "无"}`
      );
    }

    // ---- 6b. 「我的」页面的连通性自检 ----
    //
    // 这一段是给真机排查用的：手机上连不上时，用户在页面上看到的就是
    // 「请求了哪个地址」和具体原因。这里确认它真的会填上结果，
    // 而不是只画了个空壳。
    const mePage = await openPage("/pages/me/index");
    const meData = await readPageData(mePage.pageId);
    const probedUrl = String(meData.apiUrl ?? "");
    record(
      "「我的」页面自检会显示实际请求的接口地址",
      probedUrl.includes("/api/health") && Boolean(meData.apiDetail),
      probedUrl
        ? `地址=${probedUrl}，结果=${meData.apiOk ? "连接正常" : "异常"}，说明=${meData.apiDetail}`
        : "页面没有填上接口地址"
    );

    // ---- 7. 详情页：用真实条目 id 打开 ----
    const firstId = items[0]?.id;
    if (firstId) {
      const detail = await openPage(
        `/pages/detail/index?id=${encodeURIComponent(firstId)}`
      );
      const detailData = await readPageData(detail.pageId);
      record(
        "详情页可按真实条目打开",
        String(detail.route ?? "").includes("pages/detail") &&
          Object.keys(detailData).length > 0,
        `路由=${detail.route ?? "?"}，字段=${Object.keys(detailData).slice(0, 8).join("、")}`
      );
    } else {
      record("详情页可按真实条目打开", false, "首页没有条目可用于测试");
    }

    // ---- 8. 写链路：上传图片 → 发布 → 读取 → 编辑 → 删除 ----
    //
    // 这一段走的是小程序自己使用的 wx.request，因此能验证客户端实际发出的
    // 请求体（data URL、字段名、方法）服务端是否接受——单元测试用的是
    // fetch/app.inject，覆盖不到这一层。
    const API = configuredApiBaseUrl();
    console.log(`写链路使用配置中的 API 地址：${API}\n`);

    /**
     * 读取小程序自己保存的会话令牌。
     *
     * 这样写请求用的是**小程序真实持有的身份**，与页面里的请求完全一致；
     * 而不是脚本另造一个身份。键名与 utils/session.ts 中的 TOKEN_KEY 对应。
     */
    const stored = await callWx("getStorageSync", ["guixun-session-token"]);
    const token = String(value(stored)?.result ?? "");
    record(
      "运行环境已持有会话令牌（登录链路产物）",
      token.length > 0,
      token ? `令牌长度 ${token.length}（未打印内容）` : "存储中没有令牌"
    );

    /**
     * 用运行环境里的 wx.request 发一次真实请求。
     *
     * 与 utils/api.ts 的 sendRequest 保持一致：无 body 时**不指定**
     * content-type，让 wx.request 补上它自己的默认值（实测为
     * `application/json` + `content-length: 0`）。这一段正是为了守住
     * 「服务端必须容忍空 JSON 请求体」——否则 DELETE 在真机上会失败。
     *
     * 不传 asToken 时用小程序自己保存的令牌；传 null 表示以匿名身份请求，
     * 传字符串表示以另一个身份请求（认领链路需要两个不同用户）。
     */
    async function apiRequest(path, method, data, asToken = token) {
      const result = await callWx("request", [
        {
          url: `${API}${path}`,
          method,
          data,
          header: {
            authorization: asToken ? `Bearer ${asToken}` : "",
            ...(data === undefined ? {} : { "content-type": "application/json" })
          },
          timeout: 20000
        }
      ]);
      return value(result)?.result;
    }

    /** 在运行环境里登录出一个独立身份，用于验证「别人」的视角。 */
    async function loginAs(anonymousId) {
      const response = await apiRequest(
        "/api/auth/login",
        "POST",
        { code: `runtime-${anonymousId}`, anonymousId },
        null
      );
      return String(response?.data?.token ?? "");
    }

    /**
     * 回到首页、开启日志采集并抓一张真实渲染画面。
     *
     * 抽成函数是因为写链路在「配置地址不可达」时会提前结束，
     * 但截图这一项与后端可达性无关，仍应执行。
     */
    async function captureStage() {
      await openPage("/pages/home/index");
      await sleep(1500);

      const logEnabled = await call("App.enableLog", {});
      record(
        "已启用运行期日志采集",
        !failedCall(logEnabled),
        failedCall(logEnabled) ? JSON.stringify(logEnabled).slice(0, 60) : ""
      );

      let shot = await call("App.captureScreenshot", {}, 25000);
      if (!value(shot)?.data) {
        await sleep(2000);
        shot = await call("App.captureScreenshot", {}, 25000);
      }
      if (value(shot)?.data) {
        const target = path.resolve(SHOT_PATH ?? "wechat-runtime.png");
        writeFileSync(target, Buffer.from(value(shot).data, "base64"));
        record("已抓取真实渲染画面", true, target);
      } else {
        record("已抓取真实渲染画面", false, "截图接口未返回数据");
      }
    }

    // 1x1 透明 PNG，足够验证 data URL 的解析与落盘。
    const TINY_PNG =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

    // 写链路后续各项的名称，供不可达/限流时统一标记为跳过。
    //
    // 这些字符串必须与下面 `record(...)` 调用里的名字**逐字相同**：
    // 它们是按名字匹配的。脚本结尾会用 recordedNames 校验，对不上会明确报错，
    // 不会再出现「改名后漏掉一项」这种静默失败。
    const WRITE_CHECKS = [
      "运行环境可上传图片（data URL → 服务端落盘）",
      "运行环境可发布信息（含上传的图片）",
      "发布者本人可读到自己的联系方式（ownerContact）",
      "运行环境可编辑自己发布的信息",
      "非发布者读不到联系方式（申请者读不到 + 匿名被拒）",
      "运行环境可提交认领申请",
      "重复认领被拒绝（409）",
      "发布者能看到申请及其联系方式",
      "无请求体 POST 可用（标记已联系）",
      "运行环境可删除自己发布的信息",
      "删除后条目确实不可读（清理干净）"
    ];

    /*
     * 要跳过的项，按**名字**取，不用下标切片。
     *
     * 这里原先是 `WRITE_CHECKS.slice(3)`，意思是「发布之后的都跳过」。
     * 但列表第 3 项（下标 2）正好是「发布者本人可读到联系方式」，
     * 于是限流时这一项既没被 record、也没被 skip —— **静默消失**，
     * 24 项里只出 23 项，而人多半盯着失败数、不会去数总数。
     * 下标是错的，名字是对的；所以改成从某个名字开始取。
     */
    const checksAfter = (name) => {
      const at = WRITE_CHECKS.indexOf(name);
      if (at < 0) {
        throw new Error(`WRITE_CHECKS 里没有「${name}」，跳过范围无法确定`);
      }
      return WRITE_CHECKS.slice(at);
    };

    // 先确认配置的地址可达。若配置成局域网地址而当前网络不通（换了网络环境
    // 或没跑 miniapp:lan），后续写链路会全线失败——那是环境问题，不是缺陷。
    const probe = await apiRequest("/api/health", "GET");
    if (probe?.statusCode !== 200) {
      const hint = `配置的 API 地址 ${API} 当前不可达，请确认服务已启动且与手机同网段`;
      for (const name of WRITE_CHECKS) {
        skip(name, hint);
      }
      await captureStage();
      return;
    }

    const upload = await apiRequest("/api/uploads", "POST", { dataUrl: TINY_PNG });
    const uploadedUrl = upload?.data?.url;
    if (upload?.statusCode === 429) {
      // 上传限额是每用户 10 分钟 12 次，反复运行也会撞上。
      skip(
        "运行环境可上传图片（data URL → 服务端落盘）",
        "已触发服务端限流（上传：每用户 10 分钟 12 次），请等几分钟后重跑"
      );
    } else {
      record(
        "运行环境可上传图片（data URL → 服务端落盘）",
        upload?.statusCode === 200 && typeof uploadedUrl === "string",
        uploadedUrl
          ? `POST /api/uploads → ${upload.statusCode}，${uploadedUrl}`
          : `状态 ${upload?.statusCode ?? "无响应"}：${JSON.stringify(upload?.data ?? {}).slice(0, 120)}`
      );
    }

    let createdId = "";
    let rateLimited = false;
    if (uploadedUrl) {
      const created = await apiRequest("/api/items", "POST", {
        type: "found",
        title: "运行期检查条目",
        category: "其他",
        location: "运行期检查地点",
        description: "这条信息由运行期检查脚本创建，用于验证发布与编辑链路。",
        contactOwner: "runtime-check-contact",
        occurredAt: new Date().toISOString(),
        imageUrls: [uploadedUrl]
      });
      createdId = created?.data?.id ?? "";
      rateLimited = created?.statusCode === 429;

      // 限流不是缺陷，而是限流本身在生效。若在这里记成 FAIL，
      // 输出里会先出现一条刺眼的失败，把「只是需要等一会儿」误读成回归。
      if (rateLimited) {
        skip(
          "运行环境可发布信息（含上传的图片）",
          "已触发服务端限流（创建条目：每用户 10 分钟 6 次），请等几分钟后重跑"
        );
        for (const name of checksAfter("发布者本人可读到自己的联系方式（ownerContact）")) {
          skip(
            name,
            "已触发服务端限流（创建条目：每用户 10 分钟 6 次），请等几分钟后重跑"
          );
        }
      } else {
        record(
          "运行环境可发布信息（含上传的图片）",
          created?.statusCode === 201 && Boolean(createdId),
          createdId
            ? `POST /api/items → ${created.statusCode}，id=${createdId}`
            : `状态 ${created?.statusCode ?? "无响应"}：${JSON.stringify(created?.data ?? {}).slice(0, 160)}`
        );
      }
    }

    // 被限流时后续写操作无法进行。这不是缺陷——创建条目的限额是
    // 每用户 10 分钟 6 次，短时间内反复运行本脚本就会撞上。
    // 跳过动作已在上面的 rateLimited 分支里做过，这里不再重复。
    if (rateLimited) {
      // 已在发布那一处统一标记跳过。
    } else if (createdId) {
      // 发布者本人应当能读到联系方式。
      // 注意 GET /api/items/:id 直接返回条目对象本身（不是 { item } 包装）。
      const detail = await apiRequest(
        `/api/items/${encodeURIComponent(createdId)}`,
        "GET"
      );
      const ownerContact = detail?.data?.ownerContact;
      record(
        "发布者本人可读到自己的联系方式（ownerContact）",
        detail?.statusCode === 200 &&
          detail?.data?.isOwner === true &&
          typeof ownerContact === "string" &&
          ownerContact.length > 0,
        `GET 详情 → ${detail?.statusCode}，isOwner=${detail?.data?.isOwner}，ownerContact=${ownerContact ? "有值" : "为空"}`
      );

      const updated = await apiRequest(
        `/api/items/${encodeURIComponent(createdId)}`,
        "PUT",
        {
          type: "found",
          title: "运行期检查条目（已编辑）",
          category: "其他",
          location: "运行期检查地点",
          description: "这条信息已由运行期检查脚本编辑，用于验证发布者编辑能力。",
          contactOwner: "runtime-check-contact",
          occurredAt: new Date().toISOString(),
          imageUrls: [uploadedUrl]
        }
      );
      record(
        "运行环境可编辑自己发布的信息",
        updated?.statusCode === 200,
        `PUT /api/items/:id → ${updated?.statusCode ?? "无响应"}`
      );

      // ---- 认领链路 + 联系方式保护 ----
      //
      // 这是唯一没被写链路覆盖的接口组，而且它正好是联系方式保护的边界：
      // 申请者提交联系方式，只有发布者本人能读到。
      //
      // 角色分配必须分清，否则会把「申请者」当成「发布者」：
      //   stranger（新登录的独立身份）= 申请者，他发布第二条目
      //   token（小程序自己持有的身份）= 另一个人，去申请 stranger 的条目
      const strangerToken = await loginAs(`stranger-${Date.now()}`);
      const strangerCreation = await apiRequest("/api/items", "POST", {
        type: "lost",
        title: "认领链路检查条目",
        category: "其他",
        location: "运行期检查地点",
        description: "这条信息用于验证认领申请与联系方式保护。",
        contactOwner: "runtime-owner-contact",
        occurredAt: new Date().toISOString(),
        imageUrls: [uploadedUrl]
      }, strangerToken);
      const strangerItemId = strangerCreation?.data?.id ?? "";
      // 这一步也可能是限流：创建条目的额度按用户计，跑到这里刚好用尽。
      // 若不单独识别，会把它记成 FAIL，把「再等几分钟」误报成回归。
      const strangerRateLimited = strangerCreation?.statusCode === 429;
      // 失败原因要如实带出来：可能是限流、也可能是登录没拿到令牌。
      const strangerFailure = !strangerToken
        ? "第二个身份登录失败，没有拿到会话令牌"
        : strangerRateLimited
          ? "已触发服务端限流（创建条目：每用户 10 分钟 6 次），请等几分钟后重跑"
          : `创建第二个身份的条目失败：状态 ${strangerCreation?.statusCode ?? "无响应"} ${JSON.stringify(strangerCreation?.data?.error?.code ?? strangerCreation?.data ?? {}).slice(0, 80)}`;

      /**
       * 限流时记「跳过」，其它失败记「失败」。
       * 限流说明限流本身在生效，不是代码缺陷；混记为失败会把
       * 「等几分钟再跑」误读成回归。
       */
      const recordStrangerCheck = (name) => {
        if (strangerRateLimited) {
          skip(name, strangerFailure);
        } else {
          record(name, false, strangerFailure);
        }
      };

      if (strangerItemId) {
        // 当前的 token 是「别人」：看这条信息时不应拿到发布者联系方式。
        const strangerView = await apiRequest(
          `/api/items/${encodeURIComponent(strangerItemId)}`,
          "GET"
        );
        // 匿名视角同样不应拿到。
        const anonView = await apiRequest(
          `/api/items/${encodeURIComponent(strangerItemId)}`,
          "GET",
          undefined,
          null
        );
        /*
         * 匿名视角：服务端**要求先登录**，所以这里期待的是 401，而不是 200。
         *
         * 这条断言原先写的是「匿名也能 200、只是看不到联系方式」——
         * 那是**想当然**：实测匿名请求拿到的是
         * `401 {"error":{"code":"LOGIN_REQUIRED"}}`。公开信息也要先进入小程序
         * 完成微信登录，这是门禁的设计，不是缺陷。
         *
         * 断言写错比没有断言更糟：它把「匿名被挡住了」这条真实的安全事实
         * 记成了一条永远失败的检查，而详细信息里又只印 isOwner 与 ownerContact，
         * 看不出状态码，于是每次都被当成联系方式泄露去查。
         *
         * 现在两件事一起断言：
         *   1. 匿名被拒（401）；
         *   2. **响应体里不含联系方式**（防的是「报错时把数据一起带出来」，
         *      只判状态码是防不住这种泄露的）。
         */
        const anonBody = JSON.stringify(anonView?.data ?? {});
        record(
          "非发布者读不到联系方式（申请者读不到 + 匿名被拒）",
          strangerView?.statusCode === 200 &&
            strangerView?.data?.isOwner === false &&
            strangerView?.data?.ownerContact == null &&
            anonView?.statusCode === 401 &&
            !anonBody.includes("runtime-owner-contact"),
          `申请者 isOwner=${strangerView?.data?.isOwner} ownerContact=${JSON.stringify(strangerView?.data?.ownerContact)}；` +
            `匿名 → HTTP ${anonView?.statusCode ?? "无响应"} ${String(anonView?.data?.error?.code ?? "")}，` +
            `响应体${anonBody.includes("runtime-owner-contact") ? "★ 含联系方式" : "不含联系方式"}`
        );

        const claim = await apiRequest(
          `/api/items/${encodeURIComponent(strangerItemId)}/claims`,
          "POST",
          {
            description: "申请者对物品特征的描述，用于运行期检查。",
            contact: "runtime-applicant-contact"
          }
        );
        record(
          "运行环境可提交认领申请",
          claim?.statusCode === 201 && Boolean(claim?.data?.id),
          `POST 认领 → ${claim?.statusCode ?? "无响应"}${
            claim?.statusCode === 400
              ? `：${JSON.stringify(claim?.data?.error?.message ?? "")}`
              : ""
          }`
        );

        const duplicate = await apiRequest(
          `/api/items/${encodeURIComponent(strangerItemId)}/claims`,
          "POST",
          {
            description: "重复提交应当被拒绝，用于运行期检查。",
            contact: "runtime-applicant-contact"
          }
        );
        record(
          "重复认领被拒绝（409）",
          duplicate?.statusCode === 409,
          `重复提交 → ${duplicate?.statusCode ?? "无响应"}`
        );

        // 发布者（strangerToken）通过 /api/me/items 读取自己条目上的申请，
        // 「我的」页面的实现列表用的就是这个接口。
        const ownerItems = await apiRequest(
          "/api/me/items",
          "GET",
          undefined,
          strangerToken
        );
        const owned = (ownerItems?.data?.items ?? []).find(
          (item) => item.id === strangerItemId
        );
        const received = owned?.claims?.find(
          (entry) => entry.contact === "runtime-applicant-contact"
        );
        record(
          "发布者能看到申请及其联系方式",
          ownerItems?.statusCode === 200 && Boolean(received),
          received
            ? `claimCount=${owned.claimCount}，申请联系方式已返回`
            : `claimCount=${owned?.claimCount ?? "无"}，claims=${owned?.claims?.length ?? 0}`
        );

        // 无请求体的 POST（微信会补空 JSON 请求体，与 DELETE 同一类风险）。
        if (received?.id) {
          const contacted = await apiRequest(
            `/api/me/claims/${encodeURIComponent(received.id)}/contacted`,
            "POST",
            undefined,
            strangerToken
          );
          record(
            "无请求体 POST 可用（标记已联系）",
            contacted?.statusCode === 200,
            `POST /api/me/claims/:id/contacted → ${contacted?.statusCode ?? "无响应"}`
          );
        }

        await apiRequest(
          `/api/items/${encodeURIComponent(strangerItemId)}`,
          "DELETE",
          undefined,
          strangerToken
        );
      } else {
        // 分别记录真实原因：只报「没有创建出第二个身份的条目」会掩盖
        // 究竟是限流、登录失败，还是其它错误码。
        for (const name of [
          "非发布者读不到联系方式（申请者读不到 + 匿名被拒）",
          "运行环境可提交认领申请",
          "重复认领被拒绝（409）",
          "发布者能看到申请及其联系方式",
          "无请求体 POST 可用（标记已联系）"
        ]) {
          recordStrangerCheck(name);
        }
      }

      const deleted = await apiRequest(
        `/api/items/${encodeURIComponent(createdId)}`,
        "DELETE"
      );
      record(
        "运行环境可删除自己发布的信息",
        deleted?.statusCode === 200,
        `DELETE /api/items/:id → ${deleted?.statusCode ?? "无响应"}`
      );

      // 清理验证：不应再能读到。
      const after = await apiRequest(
        `/api/items/${encodeURIComponent(createdId)}`,
        "GET"
      );
      record(
        "删除后条目确实不可读（清理干净）",
        after?.statusCode === 404,
        `GET 已删除条目 → ${after?.statusCode ?? "无响应"}`
      );
    } else {
      // 走到这里说明「发布」那一步已经判定过并记过结果了（上传也可能已记），
      // 所以只能补记录它之后的项，否则会重复记录导致总数与结论对不上。
      for (const name of checksAfter("发布者本人可读到自己的联系方式（ownerContact）")) {
        record(name, false, "没有创建出条目，后续写操作无法进行");
      }
    }

    // ---- 9. 回到首页并截图 ----
    await captureStage();

    /*
     * 自检：跳过名单里的名字必须都在本次运行中被真正用过。
     *
     * 名单是按名字匹配的。如果名字写错（改过断言却漏改名单），那条检查会**静默
     * 消失** —— 既不出现在结果里，也不报错，总数对不上而人看不出来。
     * 这里把这种情况变成一条明确的失败，而不是让人去翻代码。
     */
    const unmatched = WRITE_CHECKS.filter((name) => !recordedNames.has(name));
    if (unmatched.length > 0) {
      record(
        "检查脚本自检：跳过名单的断言名与断言一致",
        false,
        `这些名字在本轮没有对应的断言，改名后漏改了名单：${unmatched.join("；")}`
      );
    }
  } finally {
    socket.close();
  }

  const failed = results.filter((entry) => !entry.ok);
  const skipped = results.filter((entry) => entry.skipped);
  console.log(
    `\n${
      failed.length === 0 ? "运行期检查通过" : `运行期检查有 ${failed.length} 项未通过`
    }（共 ${results.length} 项${skipped.length > 0 ? `，其中 ${skipped.length} 项因限流跳过` : ""}）`
  );
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(`\n${error.message}`);
  console.error(
    [
      "",
      "无法连接时，请先启动自动化模式：",
      "  npm run wechat:auto",
      "并确认开发者工具已开启「服务端口」（设置 → 安全设置）。"
    ].join("\n")
  );
  process.exit(1);
});
