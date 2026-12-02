import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const projectRoot = path.resolve("apps/miniapp");
const sourceRoot = path.join(projectRoot, "miniprogram");
const failures = [];

function fail(locator, message) {
  failures.push(`${path.relative(projectRoot, locator)}: ${message}`);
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

if (failures.length > 0) {
  console.error(`小程序结构检查未通过，共 ${failures.length} 项：`);
  for (const failure of failures) {
    console.error(`- ${failure}`);
  }
  process.exit(1);
}

console.log(
  `小程序结构检查通过：${appConfig?.pages?.length ?? 0} 个页面，${jsonFiles.length} 个 JSON 配置。`
);
