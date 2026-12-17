# 微信云托管的构建上下文。
#
# 云托管默认从仓库根构建，所以入口脚本用 `npm run build -w @guixun/api`，
# 工作目录设为 apps/api（API 用 process.cwd() 定位 uploads 目录）。
#
# 只装 API 这一个 workspace：`npm ci -w @guixun/api` 的语义是「安装指定
# workspace 及其依赖」。.dockerignore 排除了 apps/web 与 apps/miniapp，
# 所以千万不要 COPY 它们的 package.json——文件不在上下文里，构建会直接失败。
#
# ---------------------------------------------------------------------------
# 构建（在云托管控制台配置）
#   构建目录：/             （仓库根，Dockerfile 也在根目录）
#   Dockerfile 路径：Dockerfile
#   监听端口：80            （与下面的 ENV PORT 一致，两者必须相同）
# ---------------------------------------------------------------------------
#
# 用 Node 24，与 package.json 的 engines 一致。
FROM node:24-bookworm-slim AS build

WORKDIR /repo

# 先只拷依赖清单：依赖没变时这一层可以复用缓存，改代码不会重装依赖。
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json

  # 云托管构建机在国内，走官方源偶尔很慢，因此允许通过构建参数换镜像源。
  ARG NPM_REGISTRY=https://registry.npmmirror.com
  # --ignore-scripts 是必需的：根 package.json 的 postinstall 会在本地补齐
  # miniprogram/config.local.ts；它指向的 scripts/ 不在云托管构建上下文里，
  # 不跳过就会在 npm ci 阶段报 MODULE_NOT_FOUND，构建直接失败。
  # 目前只有 esbuild 带安装脚本，而它只是 tsx 的开发依赖；构建用 tsc，
  # 运行阶段也不装 devDependencies，所以跳过不影响产物。
  RUN npm config set registry "$NPM_REGISTRY" \
   && npm ci -w @guixun/api --include-workspace-root --no-audit --no-fund --ignore-scripts

# 再拷源码并编译。dist 是 gitignore 的，所以构建必须在容器里做。
COPY apps/api apps/api
RUN npm run build -w @guixun/api

# ---------------------------------------------------------------------------
FROM node:24-bookworm-slim AS runtime

# 容器默认时区是 UTC。不装 tzdata 的话 TZ=Asia/Shanghai 不生效，
# 日志时间会比北京时间少 8 小时，排查问题时会看错时间线。
# 顺带装 ca-certificates：访问 api.weixin.qq.com（内容安全、对象存储临时密钥）
# 需要校验证书。
RUN apt-get update \
 && apt-get install -y --no-install-recommends tzdata ca-certificates \
 && ln -snf /usr/share/zoneinfo/Asia/Shanghai /etc/localtime \
 && echo "Asia/Shanghai" > /etc/timezone \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    PORT=80

WORKDIR /repo

# 只装生产依赖（同样只装 API 这个 workspace）。
  COPY package.json package-lock.json ./
  COPY apps/api/package.json apps/api/package.json
  ARG NPM_REGISTRY=https://registry.npmmirror.com
  # 与 build 阶段同理：必须跳过 root postinstall（云端上下文里没有 scripts/）。
  RUN npm config set registry "$NPM_REGISTRY" \
   && npm ci -w @guixun/api --include-workspace-root --omit=dev --no-audit --no-fund --ignore-scripts \
   && npm cache clean --force

COPY --from=build /repo/apps/api/dist apps/api/dist

# 工作目录是 apps/api：API 用 process.cwd() 定位 uploads 目录。
# 注意云托管**不支持挂载硬盘**，这里的 uploads 只在容器生命周期内有效；
# 正式版的图片走对象存储（小程序直传），不落在容器磁盘上。
WORKDIR /repo/apps/api

EXPOSE 80

# 不用 npm start：多一层 npm 包装会让容器收不到 SIGTERM，
# 优雅关闭（关闭数据库连接池）就不会执行。
CMD ["node", "dist/index.js"]
