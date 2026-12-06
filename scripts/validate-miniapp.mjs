import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const projectRoot = path.resolve("apps/miniapp");
const sourceRoot = path.join(projectRoot, "miniprogram");
const failures = [];
const warnings = [];

/** 发布前才需要处理的项；开发期允许存在，因此默认只提示。 */
const strict = process.argv.includes("--release");

/**
 * 上传**开发版**时使用。
 *
 * 开发版不要求 HTTPS，也不需要在小程序后台配置合法域名，因此
 * 「trial/release 是占位域名」和「config.local.ts 里留着局域网地址」
 * 这两项可以带着上传——上传后项目成员在同一局域网内就能真机测试。
 *
 * 之所以做成显式开关而不是放宽默认行为：这两项在体验版/正式版里
 * 是实打实的事故（用户装上就打不开），必须仍然默认拦住。
 * 开关留在命令行里，"我知道自己在做什么"这件事才有据可查。
 */
const developUpload = process.argv.includes("--develop-upload");

/**
 * 确认「某项只能在微信后台人工核对」已经做过。
 *
 * 有些前提压根不在项目文件里——比如后台的「基础库最低版本设置」，脚本无论
 * 怎么写都查不到。这类项只能由人去后台确认，而脚本能做的只是**记得提醒**。
 *
 * 若不提供这个开关，这类项在 `--release` 下会永久阻塞上传：无论代码多正确，
 * 校验都过不去，人只能绕过整个校验脚本（那才是真正危险的——结构性问题也会
 * 被一起绕过）。所以给它一个显式出口，并让确认过的事实仍然打印出来。
 *
 * 注意它**只**能放行人工项；脚本能自己验证的检查一律不受影响。
 */
const acknowledgedManualChecks = process.argv.includes("--ack-manual");

if (developUpload && !strict) {
  console.error(
    "--develop-upload 需要与 --release 一起使用，否则该开关不起作用。"
  );
  process.exit(2);
}

function fail(locator, message) {
  failures.push(`${path.relative(projectRoot, locator)}: ${message}`);
}

function warn(locator, message) {
  warnings.push(`${path.relative(projectRoot, locator)}: ${message}`);
}

/**
 * 记录一项「只在体验版/正式版才算事故」的提示。
 *
 * 带 `--develop-upload` 时不阻塞上传（开发版没有 HTTPS 与域名白名单限制），
 * 但改为记入 `developNotes` 并在结尾统一列出，避免这类信息被静默吞掉——
 * 它必须在上传后仍然可见，否则下次正式发布时就想不起来了。
 */
const developNotes = [];

function warnReleaseOnly(locator, message) {
  const text = `${path.relative(projectRoot, locator)}: ${message}`;
  if (developUpload) {
    developNotes.push(text);
    return;
  }
  warnings.push(text);
}

/**
 * 记录一项「只能人工在微信后台核对」的前提。
 *
 * 与 `warn` 的区别：这类项脚本**无论如何都验证不了**，所以它有一个显式的
 * 人工确认出口（`--ack-manual`）；`warn` 则始终按校验结果处理，不给人情余地。
 *
 * 确认后仍然打印（归入 `manualNotes`），因为「已经确认过」这件事在下一次
 * 发布或换人接手时同样需要知道。
 */
const manualNotes = [];

function noteManual(locator, message) {
  const text = `${path.relative(projectRoot, locator)}: ${message}`;
  if (acknowledgedManualChecks) {
    manualNotes.push(text);
    return;
  }
  warnings.push(text);
}

function readJson(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    fail(filePath, `JSON 解析失败：${error.message}`);
    return null;
  }
}

function walk(directory) {
  return readdirSync(directory).flatMap((entry) => {
    const filePath = path.join(directory, entry);
    return statSync(filePath).isDirectory()
      ? walk(filePath)
      : [filePath];
  });
}

function requireFiles(basePath, extensions, label) {
  for (const extension of extensions) {
    const filePath = `${basePath}.${extension}`;
    if (!existsSync(filePath)) {
      fail(filePath, `${label}缺少 .${extension} 文件`);
    }
  }
}

function checkWxml(filePath) {
  const source = readFileSync(filePath, "utf8").replace(/<!--[\s\S]*?-->/g, "");
  const stack = [];
  const history = [];
  const voidTags = new Set(["input", "image", "icon", "progress"]);
  const tagPattern = /<\/?([A-Za-z][\w-]*)(?:\s[^>]*?)?\/?>/g;
  let match;

  while ((match = tagPattern.exec(source))) {
    const wholeTag = match[0];
    const tag = match[1];
    if (wholeTag.startsWith("</")) {
      const opened = stack.pop();
      if (opened !== tag) {
        const context = source.slice(
          Math.max(0, match.index - 80),
          match.index + 80
        );
        fail(
          filePath,
          `标签闭合不匹配：期望 </${opened ?? "无"}>，实际 </${tag}>；附近内容：${context.replace(/\s+/g, " ")}；最近标签：${history.slice(-12).join(" → ")}`
        );
        break;
      }
    } else if (!wholeTag.endsWith("/>") && !voidTags.has(tag)) {
      stack.push(tag);
    }
    history.push(`${wholeTag.startsWith("</") ? "/" : ""}${tag}`);
  }

  if (stack.length > 0) {
    fail(filePath, `存在未闭合标签：${stack.join(", ")}`);
  }

  const openBraces = (source.match(/\{\{/g) ?? []).length;
  const closeBraces = (source.match(/\}\}/g) ?? []).length;
  if (openBraces !== closeBraces) {
    fail(filePath, `数据绑定括号数量不一致：{{ ${openBraces} / }} ${closeBraces}`);
  }

  const assetPattern = /(?:src|url)="(\/assets\/[^"{]+)"/g;
  while ((match = assetPattern.exec(source))) {
    const assetPath = path.join(sourceRoot, match[1].replace(/^\//, ""));
    if (!existsSync(assetPath)) {
      fail(filePath, `资源文件不存在：${match[1]}`);
    }
  }
}

/**
 * 检查脚本里**写死**的 `/assets/...` 路径是否存在。
 *
 * ## 为什么 WXML 检查不够
 *
 * `checkWxml` 只扫 WXML 里 `src="..."` 那一类引用，而图钉路径是在 TS 里
 * 拼出来的（`pinFor()` 按坐标来源返回不同文件）。这类路径写错时
 * `<map>` 的表现是**静默的**：图标加载不到，那个点直接不显示 ——
 * 用户看到的地图少几个点，而不会有任何报错。
 *
 * ## 只认字符串字面量，且要求带 `/assets/` 前缀
 *
 * 模板拼接出来的（比如 `` `/assets/cluster-${n}.png` ``）在这里查不到，
 * 那是**有意的**：那种路径的档位由单元测试钉死（见
 * `test/map-cluster.test.ts` 里「图钉数量的档位与生成的资源文件一一对应」），
 * 比在这里做正则猜测可靠。这里只兜住「手写路径打错字」这一种。
 */
function checkScriptAssets(filePath) {
  const source = readFileSync(filePath, "utf8").replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    ""
  );
  const assetPattern = /["'`](\/assets\/[^"'`$]+)["'`]/g;
  let match;
  while ((match = assetPattern.exec(source))) {
    const assetPath = path.join(sourceRoot, match[1].replace(/^\//, ""));
    if (!existsSync(assetPath)) {
      fail(filePath, `脚本里写死的资源文件不存在：${match[1]}`);
    }
  }
}

function checkWxss(filePath) {
  const source = readFileSync(filePath, "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    ""
  );
  let depth = 0;
  for (const character of source) {
    if (character === "{") depth += 1;
    if (character === "}") depth -= 1;
    if (depth < 0) {
      fail(filePath, "存在多余的右花括号");
      return;
    }
  }
  if (depth !== 0) {
    fail(filePath, `花括号未闭合，当前层级 ${depth}`);
  }
}

/**
 * 检查 `var(--x)` 引用的自定义属性是否有定义。
 *
 * 定义了却不存在的变量名（拼写错误）不会被微信报错：声明会按「值无效」
 * 处理，颜色或间距静默丢失，同样只有真机上才看得出来。
 * `var(--x, fallback)` 自带兜底，因此仅提示不报错。
 */
function checkCssVariables() {
  const wxssFiles = allFiles.filter((value) => value.endsWith(".wxss"));

  const defined = new Set();
  for (const filePath of wxssFiles) {
    const source = readFileSync(filePath, "utf8");
    for (const match of source.matchAll(/(--[\w-]+)\s*:/g)) {
      defined.add(match[1]);
    }
  }

  for (const filePath of wxssFiles) {
    const source = readFileSync(filePath, "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      ""
    );
    const hardMissing = new Set();
    const softMissing = new Set();

    for (const match of source.matchAll(
      /var\(\s*(--[\w-]+)\s*(,)?/g
    )) {
      const name = match[1];
      if (defined.has(name)) {
        continue;
      }
      // 有 fallback 时不会真的丢样式。
      (match[2] ? softMissing : hardMissing).add(name);
    }

    if (hardMissing.size > 0) {
      fail(
        filePath,
        `使用了未定义的 CSS 变量（样式会静默失效）：${[...hardMissing].join("、")}`
      );
    }
    if (softMissing.size > 0) {
      warn(
        filePath,
        `CSS 变量未定义但有兜底值：${[...softMissing].join("、")}`
      );
    }
  }
}

function checkHandlers(wxmlPath, scriptPath) {
  if (!existsSync(scriptPath)) {
    return;
  }

  const wxml = readFileSync(wxmlPath, "utf8");
  const script = readFileSync(scriptPath, "utf8");
  const handlerPattern =
    /(?:bind|catch)(?:tap|input|change|confirm|submit|longpress)="([A-Za-z_$][\w$]*)"/g;
  let match;

  while ((match = handlerPattern.exec(wxml))) {
    const handler = match[1];
    const definition = new RegExp(
      `(?:^|[\\s,{])${handler}\\s*(?:\\(|:)`,
      "m"
    );
    if (!definition.test(script)) {
      fail(wxmlPath, `事件处理函数未在 ${path.basename(scriptPath)} 中定义：${handler}`);
    }
  }
}

/**
 * 检查自定义组件的属性名是否存在。
 *
 * 给组件传了它不认识的属性时，微信不会报错，属性值只是永远拿不到，
 * 表现同样是「真机上这里是空的」。因此把组件 `properties` 里声明的键
 * 与模板中实际传入的属性名对一遍。
 */
function declaredComponentProperties(componentScriptPath) {
  const source = readFileSync(componentScriptPath, "utf8");
  const propertiesIndex = source.indexOf("properties:");
  if (propertiesIndex < 0) {
    return new Set();
  }

  // 取 properties: { ... } 这一段，按大括号配平截断。
  const openIndex = source.indexOf("{", propertiesIndex);
  if (openIndex < 0) {
    return new Set();
  }
  let depth = 0;
  let closeIndex = openIndex;
  for (let index = openIndex; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        closeIndex = index;
        break;
      }
    }
  }

  const body = source.slice(openIndex + 1, closeIndex);
  // 顶层键：行首（或逗号后）紧跟标识符再跟冒号。
  return new Set(
    (body.match(/(?:^|[\n,{])\s*([A-Za-z_$][\w$]*)\s*:/g) ?? []).map((entry) =>
      entry.replace(/^[\s,{]*/, "").replace(/\s*:$/, "")
    )
  );
}

/** 把 WXML 中的 kebab-case 属性名还原成组件里通常使用的 camelCase。 */
function toCamelCase(value) {
  return value.replace(/-([a-z0-9])/g, (_all, char) => char.toUpperCase());
}

function checkComponentProperties(wxmlPath, wxml, componentMap) {
  const tagPattern = /<([a-z][\w-]*)\b([^>]*?)\/?>/g;
  let tagMatch;

  while ((tagMatch = tagPattern.exec(wxml))) {
    const tag = tagMatch[1];
    const componentScriptPath = componentMap.get(tag);
    if (!componentScriptPath) {
      continue;
    }

    const declared = declaredComponentProperties(componentScriptPath);
    const attributeSource = tagMatch[2] ?? "";
    const attributePattern = /(?:^|\s)([a-z][\w-]*)\s*=/g;
    let attributeMatch;

    while ((attributeMatch = attributePattern.exec(attributeSource))) {
      const attribute = attributeMatch[1];
      // 事件绑定、wx: 指令与通用属性不是组件 property。
      if (
        /^(?:bind|catch|capture-bind|capture-catch|mut-bind)/.test(attribute) ||
        attribute.startsWith("wx:") ||
        attribute.startsWith("data-") ||
        ["class", "style", "id", "slot", "hidden", "animation"].includes(attribute)
      ) {
        continue;
      }

      if (
        !declared.has(attribute) &&
        !declared.has(toCamelCase(attribute))
      ) {
        fail(
          wxmlPath,
          `组件 <${tag}> 没有声明属性 "${attribute}"（会让该属性永远为空）`
        );
      }
    }
  }
}


/**
 * 检查 WXML 里的数据绑定是否都有来源。
 *
 * 绑定了不存在的字段时微信不会报错，只是渲染成空白——这类拼写错误在
 * 开发者工具的报错面板里看不到，只有真机上才发现「这里怎么是空的」。
 *
 * 做法偏保守：收集模板中出现的所有根标识符，再对照该页面脚本里出现的
 * 标识符。两者都对不上才报错，因此 `wx:for` 的循环变量、模板里的字面量
 * 等都不会误报。
 */
function checkBindings(wxmlPath, scriptPath) {
  if (!existsSync(scriptPath)) {
    return;
  }

  const wxml = readFileSync(wxmlPath, "utf8").replace(/<!--[\s\S]*?-->/g, "");
  const script = readFileSync(scriptPath, "utf8");

  // 脚本里出现过的标识符（data 键、解构变量、函数参数、导入等）。
  const scriptIdentifiers = new Set(
    (script.match(/[A-Za-z_$][\w$]*/g) ?? []).map((token) => token)
  );

  // 模板语法关键字与内置对象，不属于页面数据。
  const reserved = new Set([
    "true",
    "false",
    "null",
    "undefined",
    "item",
    "index",
    "true",
    "length",
    "Math",
    "JSON",
    "String",
    "Number",
    "Boolean",
    "Array",
    "Object",
    "Date"
  ]);

  const bindingPattern = /\{\{([\s\S]*?)\}\}/g;
  const unknown = new Set();
  let match;

  while ((match = bindingPattern.exec(wxml))) {
    // 先去掉字符串字面量，否则 'is-selected' 里的 selected 会被当成标识符。
    const expression = match[1].replace(/'[^']*'/g, "''").replace(/"[^"]*"/g, '""');
    // 只取根标识符：前面不是 `.`（属性访问）。
    const identifierPattern = /(^|[^.\w$])([A-Za-z_$][\w$]*)/g;
    let token;
    while ((token = identifierPattern.exec(expression))) {
      const name = token[2];
      if (reserved.has(name) || scriptIdentifiers.has(name)) {
        continue;
      }
      unknown.add(name);
    }
  }

  if (unknown.size > 0) {
    fail(
      wxmlPath,
      `绑定了脚本中不存在的变量（可能拼写错误，真机上会渲染成空白）：${[...unknown].join("、")}`
    );
  }
}

if (!existsSync(sourceRoot)) {
  console.error(`小程序源码目录不存在：${sourceRoot}`);
  process.exit(1);
}

const allFiles = walk(sourceRoot);
const jsonFiles = allFiles.filter((filePath) => filePath.endsWith(".json"));
for (const filePath of jsonFiles) {
  readJson(filePath);
}

const appConfig = readJson(path.join(sourceRoot, "app.json"));
if (appConfig?.pages) {
  for (const page of appConfig.pages) {
    if (typeof page !== "string") {
      failures.push("miniprogram/app.json: pages 中存在非字符串条目");
      continue;
    }
    requireFiles(path.join(sourceRoot, page), ["ts", "json", "wxml", "wxss"], "页面");
  }
}

/** 组件标签名 → 组件脚本路径，用于校验传入的属性名。 */
const componentMap = new Map();

for (const jsonPath of jsonFiles) {
  const config = readJson(jsonPath);
  for (const [tagName, componentPath] of Object.entries(
    config?.usingComponents ?? {}
  )) {
    if (typeof componentPath !== "string") {
      fail(jsonPath, "usingComponents 中存在非字符串路径");
      continue;
    }
    const basePath = componentPath.startsWith("/")
      ? path.join(sourceRoot, componentPath.slice(1))
      : path.resolve(path.dirname(jsonPath), componentPath);
    requireFiles(basePath, ["ts", "json", "wxml", "wxss"], "组件");
    componentMap.set(tagName, `${basePath}.ts`);
  }
}

for (const filePath of allFiles.filter((value) => value.endsWith(".wxml"))) {
  checkWxml(filePath);
  checkHandlers(filePath, filePath.replace(/\.wxml$/, ".ts"));
  checkBindings(filePath, filePath.replace(/\.wxml$/, ".ts"));
  checkComponentProperties(
    filePath,
    readFileSync(filePath, "utf8").replace(/<!--[\s\S]*?-->/g, ""),
    componentMap
  );
}

for (const filePath of allFiles.filter((value) => value.endsWith(".wxss"))) {
  checkWxss(filePath);
}

/*
 * 脚本（.ts）里写死的资源路径。
 *
 * 单独一遍而不是并进上面的 WXML 循环：资源路径可能在任意 .ts 里
 * （工具函数、页面、组件都写），而 WXML 那遍只遍历 .wxml 文件。
 */
for (const filePath of allFiles.filter((value) => value.endsWith(".ts"))) {
  checkScriptAssets(filePath);
}

checkCssVariables();

/**
 * 发布前的安全网：把「本机局域网地址被写进小程序代码」这件事变成一条明确提示。
 *
 * `apps/miniapp/miniprogram/config.local.ts` 由 `npm run miniapp:lan` 生成，
 * 里面是开发机的局域网 IP。它已被 .gitignore 忽略，但**编译打包时会一起打进去**。
 * 忘记执行 `npm run miniapp:lan:clear` 就上传体验版或发布，
 * 线上用户会连到一个他们根本访问不到的地址。
 */
const PRIVATE_IP = /\b(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b/g;
const LOCAL_HOST = /\b(?:127\.0\.0\.1|localhost)\b/g;

/**
 * `config.local.ts` **不能**加入白名单：它虽然被 git 忽略，但会被编译进小程序包，
 * 里面留着开发机的局域网 IP 就是发布事故。只有示例模板才允许出现占位地址。
 */
const LAN_ALLOWED = new Set([
  path.join(sourceRoot, "config.local.example.ts")
]);

/**
 * config.ts 里的 127.0.0.1 是**开发版**的默认地址，本身完全正常：
 * 开发版在开发者工具里勾选「不校验合法域名」即可访问。
 * 真正会阻塞发布的是体验版/正式版地址仍是占位域名，
 * 以及 config.local.ts 里还留着开发机的局域网 IP。
 */
const CONFIG_SOURCE = path.join(sourceRoot, "config.ts");

/** config.local.ts：两种模式（云托管 / 局域网）的配置都在这里。 */
const LOCAL_CONFIG_SOURCE = path.join(sourceRoot, "config.local.ts");

/**
 * 当前是否走云托管模式。
 *
 * 判据是 `config.local.ts` 里 `cloudEnvId` 非空。云托管模式下小程序用
 * `wx.cloud.callContainer` 访问服务：不需要域名、不需要 HTTPS 证书，
 * 也不需要在后台配置服务器域名，因此「本机地址」「占位域名」都不再是问题。
 */
function usesCloudContainer() {
  if (!existsSync(LOCAL_CONFIG_SOURCE)) {
    return false;
  }
  const content = readFileSync(LOCAL_CONFIG_SOURCE, "utf8");
  const match = /export\s+const\s+cloudEnvId\s*=\s*["']([^"']*)["']/.exec(content);
  return Boolean(match?.[1]?.trim());
}

for (const filePath of allFiles) {
  if (!/\.(?:ts|json|wxml|wxss|js)$/.test(filePath)) {
    continue;
  }
  if (LAN_ALLOWED.has(filePath)) {
    continue;
  }

  const content = readFileSync(filePath, "utf8");

  // 占位域名：体验版与正式版都无法使用，必须替换。
  //
  // 但云托管模式下根本不用域名（走 wx.cloud.callContainer，连服务器域名都不用
  // 配置），此时占位域名只是一个不会被读取的默认值，不该再算发布阻塞项。
  if (
    content.includes("replace-with-your-api.example.com") &&
    !usesCloudContainer()
  ) {
    warnReleaseOnly(
      filePath,
      "仍在使用占位 API 域名 replace-with-your-api.example.com，发布前必须替换为真实 HTTPS 域名，" +
        "或在 config.local.ts 里填入云托管环境 ID（cloudEnvId）改走 wx.cloud.callContainer"
    );
  }

  if (filePath === CONFIG_SOURCE) {
    // 只关心 trial / release 两行是否指向本机地址。
    for (const environment of ["trial", "release"]) {
      const match = new RegExp(`${environment}:\\s*"([^"]*)"`).exec(content);
      const target = match?.[1] ?? "";
      if (/127\.0\.0\.1|localhost|^http:\/\//.test(target)) {
        warn(
          filePath,
          `${environment} 环境地址为 "${target}"，微信体验版/正式版强制 HTTPS，必须换成可公网访问的地址`
        );
      }
    }
    // 开发版的 127.0.0.1 是预期行为，不再重复提示。
    continue;
  }

  const hits = [
    ...new Set([
      ...(content.match(PRIVATE_IP) ?? []),
      ...(content.match(LOCAL_HOST) ?? [])
    ])
  ];
  if (hits.length > 0) {
    warn(
      filePath,
      `出现本机地址 ${hits.join("、")}；开发期可用，发布前必须换成可公网访问的 HTTPS 域名`
    );
  }
}

/**
 * `config.local.ts` 的专门检查：只要里面还有一个非空地址，就是发布阻塞项。
 *
 * 不能依赖「本机地址」的正则来发现它。局域网地址不一定是 RFC1918 私网段——
 * 校园网、公司网常分配公网地址（本项目实测就是 101.5.205.116），
 * 这类地址不会被上面的 PRIVATE_IP 命中，于是安全检查会静默放行，
 * 而配置文件又实实在在会被编译进小程序包。
 *
 * 因此判据改成「有没有值」，而不是「值看起来像不像本机地址」：
 * 只要 `localApiBaseUrl` 非空，`npm run miniapp:lan:clear` 就没执行过。
 */
if (existsSync(LOCAL_CONFIG_SOURCE)) {
  const content = readFileSync(LOCAL_CONFIG_SOURCE, "utf8");
  const match = /export\s+const\s+localApiBaseUrl\s*=\s*["']([^"']*)["']/.exec(
    content
  );
  const value = match?.[1]?.trim() ?? "";

  if (!match) {
    warn(
      LOCAL_CONFIG_SOURCE,
      "无法解析 localApiBaseUrl；该文件会被编译进小程序包，发布前请确认其中没有本机地址"
    );
  } else if (value) {
    warnReleaseOnly(
      LOCAL_CONFIG_SOURCE,
      `localApiBaseUrl 仍为 "${value}"，会被编译进小程序包；发布前必须运行 npm run miniapp:lan:clear 清空`
    );
  }

  // 云托管环境 ID：填上之后小程序走 wx.cloud.callContainer，此时那个
  // 局域网地址不会被用到，也就不再是发布阻塞项。
  const cloudMatch = /export\s+const\s+cloudEnvId\s*=\s*["']([^"']*)["']/.exec(
    content
  );
  const cloudValue = cloudMatch?.[1]?.trim() ?? "";
  if (cloudValue && value) {
    warn(
      LOCAL_CONFIG_SOURCE,
      "cloudEnvId 与 localApiBaseUrl 同时非空：云托管模式下 localApiBaseUrl 不会生效，" +
        "但会被编译进包；建议运行 npm run miniapp:lan:clear 清掉，避免以后误判请求地址"
    );
  }
}

// appid 仍是测试号时，只能用于开发调试，无法发布。
const projectConfig = readJson(path.join(projectRoot, "project.config.json"));
const appId = projectConfig?.appid;
if (typeof appId === "string") {
  if (appId === "touristappid" || !/^wx[0-9a-f]{16}$/.test(appId)) {
    warn(
      path.join(projectRoot, "project.config.json"),
      `appid 为 "${appId}"，不是正式 AppID；发布前需在开发者工具中替换`
    );
  }
}

/**
 * 云托管要求基础库 ≥ 2.23.0。
 *
 * 官方原文：「微信小程序基础库版本应该在 2.23.0 及以上，请务必配套在
 * 『小程序管理后台』-『设置』-『功能设置』-『基础库最低版本设置』中，
 * 将值设定为 2.23.0 及以上。」
 *
 * 这里只能检查**开发者工具**用的 `libVersion`，后台那个最低版本设置改不了
 * 项目文件，所以即使这里通过也仍需人工去后台确认——因此提示里写明这一点，
 * 避免有人看到「本地通过」就以为万事大吉。
 */
if (usesCloudContainer()) {
  const libVersion = projectConfig?.libVersion;
  const parsed = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(libVersion ?? ""));
  const tooLow =
    parsed &&
    (Number(parsed[1]) < 2 ||
      (Number(parsed[1]) === 2 && Number(parsed[2]) < 23));

  if (tooLow) {
    fail(
      path.join(projectRoot, "project.config.json"),
      `libVersion 为 "${libVersion}"，低于云托管要求的 2.23.0；` +
        "低版本下 wx.cloud.callContainer 不存在，报错与业务无关，很难定位"
    );
  } else if (String(libVersion ?? "").trim() === "latest") {
    // 本地用 latest 是安全的，但后台上限必须人工确认一次。
    noteManual(
      path.join(projectRoot, "project.config.json"),
      "云托管模式下请确认「小程序管理后台 → 设置 → 功能设置 → 基础库最低版本设置」" +
        "已设为 2.23.0 及以上（该设置不在项目文件里，脚本无法自动检查）"
    );
  }
}

// NFC 的写入与读取都必须在真机上验收，项目结构检查无法代替。
if (appConfig?.pages?.includes("pages/nfc/index")) {
  noteManual(
    path.join(sourceRoot, "app.json"),
    "NFC 写入与读取必须用真实安卓/鸿蒙手机验收（开发者工具不能模拟 NFC 硬件）：" +
      "录入一件物品并写入标签，再用另一微信账号在「NFC」页读取该标签。" +
      "官方『NFC 标签调起小程序』能力是**可选升级**，不申请也不影响写卡与读取"
  );
}

if (failures.length > 0) {
  console.error(`小程序结构检查未通过，共 ${failures.length} 项：`);
  for (const failure of failures) {
    console.error(`- ${failure}`);
  }
  process.exit(1);
}

if (warnings.length > 0) {
  const label = strict ? "发布前待处理项" : "开发期提示";
  console.warn(`${label}，共 ${warnings.length} 项：`);
  for (const warning of warnings) {
    console.warn(`- ${warning}`);
  }
  if (strict) {
    console.error(
      "\n以上各项属于发布阻塞项，请处理后再上传体验版或发布。"
    );
    process.exit(1);
  }
}

console.log(
  `小程序结构检查通过：${appConfig?.pages?.length ?? 0} 个页面，${jsonFiles.length} 个 JSON 配置。`
);

if (developNotes.length > 0) {
  console.warn(
    `\n以下 ${developNotes.length} 项已按「仅上传开发版」放行，**体验版/正式版前必须处理**：`
  );
  for (const note of developNotes) {
    console.warn(`- ${note}`);
  }
  console.warn(
    "开发版不要求 HTTPS，也不需要配置合法域名，因此带着本机地址上传可以真机联调；\n" +
      "但体验版/正式版会因缺少合法 HTTPS 域名而无法请求接口。"
  );
}

if (manualNotes.length > 0) {
  console.warn(
    `\n以下 ${manualNotes.length} 项**脚本无法验证**，已按人工确认放行（--ack-manual）：`
  );
  for (const note of manualNotes) {
    console.warn(`- ${note}`);
  }
  console.warn(
    "若其实还没做，真机上会以「调不通云托管」的形式暴露，且报错与业务无关。"
  );
}
