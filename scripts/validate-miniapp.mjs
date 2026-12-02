import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const projectRoot = path.resolve("apps/miniapp");
const sourceRoot = path.join(projectRoot, "miniprogram");
const failures = [];
const warnings = [];

/** 发布前才需要处理的项；开发期允许存在，因此默认只提示。 */
const strict = process.argv.includes("--release");

function fail(locator, message) {
  failures.push(`${path.relative(projectRoot, locator)}: ${message}`);
}

function warn(locator, message) {
  warnings.push(`${path.relative(projectRoot, locator)}: ${message}`);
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

for (const jsonPath of jsonFiles) {
  const config = readJson(jsonPath);
  for (const componentPath of Object.values(config?.usingComponents ?? {})) {
    if (typeof componentPath !== "string") {
      fail(jsonPath, "usingComponents 中存在非字符串路径");
      continue;
    }
    const basePath = componentPath.startsWith("/")
      ? path.join(sourceRoot, componentPath.slice(1))
      : path.resolve(path.dirname(jsonPath), componentPath);
    requireFiles(basePath, ["ts", "json", "wxml", "wxss"], "组件");
  }
}

for (const filePath of allFiles.filter((value) => value.endsWith(".wxml"))) {
  checkWxml(filePath);
  checkHandlers(filePath, filePath.replace(/\.wxml$/, ".ts"));
}

for (const filePath of allFiles.filter((value) => value.endsWith(".wxss"))) {
  checkWxss(filePath);
}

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

for (const filePath of allFiles) {
  if (!/\.(?:ts|json|wxml|wxss|js)$/.test(filePath)) {
    continue;
  }
  if (LAN_ALLOWED.has(filePath)) {
    continue;
  }

  const content = readFileSync(filePath, "utf8");

  // 占位域名：体验版与正式版都无法使用，必须替换。
  if (content.includes("replace-with-your-api.example.com")) {
    warn(filePath, "仍在使用占位 API 域名 replace-with-your-api.example.com，发布前必须替换为真实 HTTPS 域名");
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
