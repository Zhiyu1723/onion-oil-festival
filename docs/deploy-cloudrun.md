# 部署到微信云托管

本文是「把 API 搬到微信云托管」的完整操作手册，按顺序做完即可上线。

代码侧已经改好（Dockerfile、云托管身份识别、对象存储直传、数据库适配），
本文主要是**控制台操作**和**上线前检查**。

---

## 为什么走云托管

先说清楚这条路解决了什么，避免以后又绕回域名方案：

| 问题 | 自建服务器 + 域名 | 微信云托管 |
|---|---|---|
| ICP 备案 | **必须**，要 1～3 周 | 不需要 |
| 域名 | 必须购买、解析、配 HTTPS 证书 | 不需要 |
| 服务器 | 必须有一台常年开机的公网机器 | 不需要 |
| 小程序后台配置服务器域名 | 必须 | **不需要** |
| 获取用户 openid | `wx.login` → 换 code → 换 openid，要 AppSecret | 请求头里直接有 |
| 成本 | 服务器费用 | 按量，可缩到 0 |

云托管的小程序端调用走的是微信私有通道（`wx.cloud.callContainer`），
官方文档明确说明**无需在小程序后台配置「服务器域名」**——这正是原先卡住的
地方。

> 之前评估过的「用自己电脑当服务器」「用 `吉林市奶龙高中.shop`」两条路都已
> 排除，原因见下文附录。

---

## 一、控制台操作（必须人工完成）

代码无法代替这部分，因为都要在网页控制台点。

### 1. 开通云托管环境

1. 打开 [微信云托管控制台](https://cloud.weixin.qq.com/cloudrun)
2. 用小程序的管理员微信扫码登录
3. 按提示创建环境，选**按量计费**（演示期足够便宜，闲置可缩容到 0）

创建好后记下**环境 ID**，形如 `prod-1a2b3c4d`。小程序端要用它。

### 2. 创建 MySQL

「云托管控制台 → MySQL → 新建」。

几点必须知道：

- 只支持 **MySQL 5.7 / 8.0**，且只有 **InnoDB**（本项目用的就是 InnoDB）；
- 它是**无服务器版**：闲置约 10 分钟会自动暂停，恢复期首个连接会失败。
  代码里已经做了重试（`apps/api/src/db.ts` 的 `execSchemaWithRetry`），
  所以你会看到启动稍慢，但不会失败；
- **只允许同环境内网访问**，本机 `mysql` 客户端连不上。要查数据请用
  「云端调试 → webshell」跑 `node scripts/inspect-db.mjs`，或看本文第五节。

创建后到「MySQL → 详情」复制三项信息：**内网地址、用户名、密码**。

> ⚠️ 注意：**只有用「模板部署」自动开通的数据库**才会自动注入
> `MYSQL_ADDRESS` / `MYSQL_USERNAME` / `MYSQL_PASSWORD` 三个环境变量。
> 手动开通的不会，需要在第 4 步手工填。

### 3. 开通对象存储

「云托管控制台 → 对象存储」按提示开通，然后在「存储配置」里记下：

- **存储桶名称**（形如 `6537-prod-1a2b3c4d-1300000000`）
- **地域**（默认 `ap-shanghai`）

正式版的图片走对象存储：小程序用 `wx.cloud.uploadFile` **直接上传**，
不经过 API。

> 为什么不经过 API：`callContainer` 的**请求体上限是 100 KiB**，
> 而一张压缩后的照片转成 base64 通常有好几百 KiB，走 API 必然失败。
> 直传既绕开限制，也省掉一次中转。

### 4. 创建服务

「云托管控制台 → 服务管理 → 新建服务」，关键配置：

| 配置项 | 值 | 说明 |
|---|---|---|
| 服务名称 | `guixun-api` | **必须与小程序里 `CLOUD_SERVICE_NAME` 一致**，否则报「服务不存在」 |
| 部署方式 | 代码包 / 仓库 | 见第 5 步 |
| 监听端口 | `80` | **必须与 Dockerfile 的 `ENV PORT=80` 一致** |
| 构建目录 | `/` | 仓库根，Dockerfile 就在根目录 |
| Dockerfile 路径 | `Dockerfile` | |
| 最小副本数 | `0` | 省钱；代价是闲置后首次请求要等冷启动 |
| 最大副本数 | `1` | 演示期足够 |

环境变量（「服务设置 → 环境变量」）：

```dotenv
MYSQL_ADDRESS=<内网地址，形如 10.0.0.5:3306>
MYSQL_USERNAME=<数据库用户名>
MYSQL_PASSWORD=<数据库密码>
MYSQL_DATABASE=lost_and_found
```

另外两个**可选**：

```dotenv
# 关掉门禁只用于排查问题；正式运行不要关。
LOGIN_REQUIRED=1

# 可选 AI 语义重排（不配也能用，会自动降级为本地模糊匹配）
OPENAI_API_KEY=
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=gpt-4.1-mini
```

**不需要配 `WX_APPSECRET`**：云托管直接在请求头里注入 openid，
服务端不需要拿 code 去换，也就用不上 AppSecret。

时区由 Dockerfile 处理（装了 `tzdata` 并设 `TZ=Asia/Shanghai`），
不用配环境变量。

### 5. 部署代码

两种方式，推荐第一种：

**方式 A：控制台直接上传代码包**

「服务管理 → 部署发布 → 上传代码包」。注意代码包大小限制是 **2 MiB**——
本项目源码远小于这个值，但要确认没有把 `node_modules`、`.devtools` 打进去
（`.dockerignore` 已经排除，但打包时要确保它生效）。

**方式 B：关联 Git 仓库**

「服务设置 → 代码源」绑定仓库和分支，之后每次 push 可自动构建。

构建时间通常 2～5 分钟。构建日志里如果看到 `npm ci` 很慢，可以在服务设置里
加构建参数 `NPM_REGISTRY=https://registry.npmmirror.com`（Dockerfile 里已把
它作为默认值）。

---

## 二、小程序端配置

改一个常量即可切换运行模式：

编辑 `apps/miniapp/miniprogram/config.local.ts`，填入环境 ID：

```ts
export const cloudEnvId = "prod-1a2b3c4d";   // ← 第 1 步拿到的环境 ID
export const localApiBaseUrl = "";           // ← 清空，云托管模式不用它
```

然后清掉局域网地址残留并校验：

```powershell
npm run miniapp:lan:clear          # 清空 localApiBaseUrl（会保留 cloudEnvId）
npm run validate:miniapp:release   # 确认没有本机地址残留
```

校验通过后，在微信开发者工具里上传 —— **不需要**配置服务器域名，
也不需要「不校验合法域名」。

`CLOUD_SERVICE_NAME` 在 `apps/miniapp/miniprogram/utils/api.ts`，默认
`guixun-api`。**如果控制台里服务名不是这个，必须同步改**，否则所有请求都会
报「服务不存在」，而错误信息看起来跟业务无关，很容易查错方向。

---

## 三、上线前检查清单

按顺序过一遍：

- [ ] 云托管环境已创建，环境 ID 已填入 `config.local.ts` 的 `cloudEnvId`
- [ ] MySQL 已创建，三个 `MYSQL_*` 环境变量已配到服务上
- [ ] 服务名与控制台一致（默认 `guixun-api`）
- [ ] 监听端口为 `80`，与 Dockerfile 的 `ENV PORT` 一致
- [ ] `npm run miniapp:lan:clear` 已执行，`localApiBaseUrl` 为空
- [ ] `npm run validate:miniapp:release` 无阻塞项
- [ ] `npm test` 全绿（77 项）
- [ ] 部署后访问 `/api/health` 返回 `{"ok":true,...}`
- [ ] 在小程序里走通一次「发布 → 检索 → 申请 → 联系」
- [ ] 后端日志时间是北京时间（验证 tzdata 生效）
- [ ] 上传一张图片，确认 `<image>` 能显示出来

### 上线后仍待处理（不影响先跑起来）

这些是审核规范要求、但目前还没实现的，正式提审前需要补：

1. **内容安全过滤**（审核规范 3.2.11）：UGC 内容必须过 `security.msgSecCheck`。
   云托管的「开放接口服务」让这件事不需要 AppSecret——在容器里直接
   `POST http://api.weixin.qq.com/wxa/msg_sec_check` 即可，鉴权自动处理。
2. **「退出登录」入口**（3.5.5）：`pages/me/index.wxml` 里缺这个入口。
3. **账号注销与数据删除**（3.4.1）：目前存了 `contact_owner` /
   `applicant_contact`，但没有删除接口。
4. **测试账号**（3.3.4）：给审核员准备一个能走通全流程的账号。

---

## 四、本地开发（不受影响）

云托管上线后，本机开发流程完全不变：

```powershell
npm run db:setup      # 首次：下载免安装 MariaDB（约 93 MB）
npm run db:start      # 启动（127.0.0.1:3307）
npm run dev           # 起 Web + API
```

`config.local.ts` 里两个常量**同一时间只用一个**：

| 场景 | `cloudEnvId` | `localApiBaseUrl` |
|---|---|---|
| 本机开发 / 真机调试 | 空 | 本机局域网 IP |
| 体验版 / 正式版 | 环境 ID | 空 |

开发版在开发者工具里仍可勾选「不校验合法域名」访问局域网 HTTP 地址。

---

## 五、排错

### 容器起不来

看「服务日志」。常见原因：

| 日志 | 原因 | 处理 |
|---|---|---|
| `缺少 MYSQL_ADDRESS 环境变量` | 环境变量没配 | 检查第 4 步 |
| `无法从 MYSQL_ADDRESS 解析出主机名` | 地址带了 `mysql://` 前缀或格式不对 | 填裸的 `host:port` |
| `is resuming, please try connecting again` | MySQL 闲置恢复中 | 代码会自动重试；持续失败检查数据库是否正常 |
| `ER_ACCESS_DENIED_ERROR` | 用户名/密码错 | 从控制台重新复制 |
| `ER_BAD_DB_ERROR` | 库不存在 | 到 MySQL 控制台建库，或设 `MYSQL_DATABASE=lost_and_found` |

### 请求报「服务不存在」

`CLOUD_SERVICE_NAME` 与控制台服务名不一致。改
`apps/miniapp/miniprogram/utils/api.ts` 里的常量。

### 请求报「不在以下 request 合法域名列表中」

说明实际走的还是 `wx.request`（域名模式），即 `cloudEnvId` 没生效。
检查 `config.local.ts` 里 `cloudEnvId` 是否非空，以及 `wx.cloud.init`
是否成功（启动日志里有「云托管初始化失败」就是 init 失败）。

### 图片上传失败

- 报「无法识别这张图片的格式」：所选图片不是 JPG/PNG/WebP。
- 报云存储相关错误：对象存储没开通，或环境 ID 不对。
- 图片上传成功但显示不出来：**文件缺少元数据时小程序端读不到**。
  小程序直传（`wx.cloud.uploadFile`）会自动带元数据，所以不用管；
  但如果你以后改成服务端上传，必须调 `/_/cos/metaid/encode` 拿元数据、
  写到 `x-cos-meta-fileid` 头里。

### 冷启动很慢

最小副本数为 0 时，闲置后第一个请求要等容器启动（数秒）。演示期可以接受；
要消除的话把最小副本数设为 1（会有常驻费用）。

### 查数据库内容

数据库只允许内网访问，本机连不上。用「云端调试 → webshell」：

```bash
cd /repo && node scripts/inspect-db.mjs
```

它会打印表列表、各表行数、条目状态分布。环境变量已由云托管注入，
不需要额外配置。

---

## 附录：为什么不用另外两条路

### 用自己电脑当服务器

行不通，三个独立原因：

1. **入站 IPv4 被 NAT 挡住**。本机有可路由的 IPv6
   （`2402:f000:5:c801::/64`，清华 ASN 45576），但 IPv4 入站不通，
   手机在移动网络下访问不到。
2. **ICP 备案办不下来**。备案要求服务器在境内且 IP 归属可查，
   清华分配的 IP 无法用于个人备案。
3. **审核期电脑关不掉**。小程序审核要等，电脑必须全程在线，
   笔记本做不到。

### 用 `吉林市奶龙高中.shop`

同样不行，而且理由更硬：

1. **中文域名不能用于接口**。官方规定中文域名「仅可用于品牌展示官网，
   不支持小程序、公众号、API 接口、后台系统等业务场景」，且只有
   `.cn` / `.中国` / `.政务` 支持备案。
2. **当前解析到 Cloudflare**（`104.21.94.5` / `172.67.217.203`），
   备案要求服务器 IP 在境内。
3. **名称本身过不了审核**。「奶龙」是注册的卡通 IP，「吉林市…高中」
   暗示官方学校，分别触碰审核规范 1.1（不得侵权、不得冒充官方机构）。

> `.SHOP` 本身在可备案的英文后缀列表里，所以问题不在后缀，
> 而在于它是中文域名 + 解析到境外 + 名称侵权。

### 其他被云托管挡住的方案

- **挂载硬盘**：云托管官方明确「挂载硬盘，目前还不支持」，
  所以不能用容器磁盘存图片——这也是图片必须走对象存储的原因。
- **容器里自建 MySQL**：官方明确「请不要在云托管服务中部署 MySQL…
  数据无法持久化保存」，容器重建数据就没了，所以必须用云托管 MySQL。
- **Docker Compose**：云托管不支持，只能单容器单端口。
