# “宝贝回家”——沐沐寻物

一个面向水木书院从游节场景的失物招领系统。系统只负责集中发布、检索和转交联系申请，不保管物品，也不判断物品归属。项目同时提供 Web 版和原生微信小程序。

## 当前功能

- 按关键词、信息类型、类别、地点和日期检索寻物/招领信息
- 关键词支持本地模糊召回，可处理近似用词、错别字和非连续关键词
- 详情页自动推荐相反类型的可能相关信息，搜索和推荐均明确标注“仅供参考”
- 发布寻物或招领信息，可附带一张经过浏览器压缩的参考图片
- 查看信息详情并提交认领申请
- 在“我的记录”中查看发布、收到的申请和提交过的申请
- 发布者可以标记已联系并关闭信息
- NFC 个人物品录入、编辑、丢失/找回状态、写入与解绑
- 拾获者在小程序内读取 NFC 标签进入预填物品的招领页，物主可查看关联招领并继续联系
- 公开页面不返回发布者完整联系方式；申请联系方式仅由发布者在自己发布的信息下查看
- 访客门禁：未登录无法读写业务数据，身份来源可插拔（见下文）

## 技术栈

- Node.js 24
- Fastify 5
- MySQL 8.0 / MariaDB 11（本地开发用免安装 MariaDB，见下文）
- React 19、Vite 8、TypeScript
- 原生微信小程序、WXML、WXSS、TypeScript
- npm workspaces

## 本地运行

需要先安装 Node.js 24 或更高版本，以及一个本地数据库。

```powershell
npm run db:setup    # 首次：下载免安装 MariaDB（约 93 MB，解压到 .devtools/）
npm run db:start    # 启动数据库（127.0.0.1:3307）
npm install
npm run dev
```

启动后访问：

- Web：<http://127.0.0.1:5173>
- API：<http://127.0.0.1:3001>

开发模式下 Vite 会把 `/api` 和 `/uploads` 代理到 API 服务。

数据库相关的常用命令：

```powershell
npm run db:status   # 查看运行状态与账号连通性
npm run db:stop     # 停止
```

> 端口用 3307 而不是默认的 3306，是为了给将来可能安装的系统 MySQL 让位。

只想起后端（例如给手机真机调试、或要用管理后台）时用：

```powershell
npm run serve
```

它会拉起 API，并打印**当前局域网地址、管理口令和门禁状态**，
省去手动 `ipconfig` 找 IP 的步骤（局域网 IP 每次换网络都会变）。

## 微信小程序

小程序源码位于 `apps/miniapp`，复用现有 Fastify API、数据库和 AI 匹配逻辑。

1. 启动 API：`npm run dev -w @guixun/api`（默认监听 `0.0.0.0:3001`，真机需要）
2. 打开微信开发者工具，选择“导入项目”
3. 项目目录选择 `apps/miniapp`
4. 本地调试可使用测试号；正式发布前在开发者工具中替换为自己的 AppID
5. 在“详情 → 本地设置”中勾选“不校验合法域名”，开发版才能访问 HTTP 地址

### NFC 个人物品

底部「NFC」页支持个人物品录入、NDEF 标签写入、资料管理、丢失/找回状态、解绑和关联招领查询。
拾获者在小程序内点「读取一张标签」贴一下标签，即可进入预填物品的招领发布页。

> **为什么不是「碰一下自动拉起小程序」**：那是微信一项**独立的额外能力**
> （「NFC 标签打开小程序」），要求硬件设备接入并取得 `model_id`，个人主体通常看不到申请入口。
> 所以本项目默认走**小程序内读卡**：标签里写入一串随机凭证，小程序读到后本地解析再跳转。
> 拿不到 `model_id` 不影响写卡与读取，只是拾获者需要先打开小程序。
> 完整机制、NDEF/AAR 格式、真机步骤与 iOS 限制见 [docs/nfc.md](docs/nfc.md)。

小程序有两种访问后端的方式，由 `apps/miniapp/miniprogram/config.local.ts`
里的两个常量决定（**同一时间只用一个**）：

| 常量 | 用途 |
|---|---|
| `cloudEnvId` | 云托管环境 ID。填上后走 `wx.cloud.callContainer`：不需要域名、HTTPS 证书，也不需要在后台配置服务器域名。体验版/正式版用这个 |
| `localApiBaseUrl` | 局域网地址。只用于开发版真机调试 |

**真机调试**：手机上的 `127.0.0.1` 指向手机自身，需要先写入电脑的局域网地址：

```powershell
npm run miniapp:lan        # 探测本机局域网 IP 并写入，同时验证连通性
npm run miniapp:lan:clear  # 发布前清空（会保留 cloudEnvId）
```

校园网常启用客户端隔离（如 `Tsinghua-Secure`），此时同一 WiFi 下的设备无法互相访问，
需改用手机热点或普通路由器。完整排查步骤见 `apps/miniapp/README.md`。

正式版部署到云托管的步骤见 [docs/deploy-cloudrun.md](docs/deploy-cloudrun.md)。

## 登录身份与访客门禁

平台默认**要求访客登录**：除认证接口、健康检查、静态资源和管理后台之外的所有接口
在未登录时一律返回 401。门禁规则采用「默认拒绝」，将来新增的接口自动受保护。

登录方式**只有微信登录**，并且是**静默**的：用户不需要做任何操作，
因此**小程序里没有登录页**。身份有两种来源，由运行模式决定：

| 运行模式 | 身份来源 | 是否需要 `WX_APPSECRET` |
|---|---|---|
| 云托管（正式版） | 云托管在请求头注入 `X-WX-OPENID` | **不需要** |
| 局域网调试 | `wx.login` → `code2Session` 换 openid | 需要 |

云托管模式下服务端直接从请求头拿到 openid，省掉一次网络往返，也不再依赖
AppSecret。**这个头必须配合 `X-WX-SOURCE` 一起校验**：只看 `X-WX-OPENID`
的话，任何能访问服务的人都能伪造一个 openid 冒充别人。官方文档明确说明
「如需保证调用来源是微信生态端，请判断 `X-WX-SOURCE` 头部是否存在」，
所以「该头存在」就是可信判据。

局域网模式仍走 `wx.login`：所有请求带 `Authorization: Bearer <token>`，
有效期 30 天并支持静默重登。未配置 `WX_APPSECRET` 时会退化成开发模式
（由设备临时 ID 派生稳定身份，**不校验真实微信身份**），仅适合本地开发。

> 门禁的判定细节：`x-user-id`（接入登录前的临时设备身份）**不算已登录**。
> 那个请求头是客户端随便填的，用它判门禁等于没有门禁——伪造一个头部就能读到全库数据。
> 它现在只用于数据归属，不用于鉴权。

## 部署到微信云托管

正式版部署在微信云托管上，**不需要 ICP 备案、不需要域名、不需要 HTTPS 证书，
也不需要在小程序后台配置服务器域名**。完整操作步骤（含控制台配置、
环境变量清单和上线前检查清单）见 [docs/deploy-cloudrun.md](docs/deploy-cloudrun.md)。

图片在云托管模式下由小程序**直传对象存储**（`wx.cloud.uploadFile`）：
`callContainer` 的请求体上限是 100 KiB，图片走 API 通道必然失败。

## 可选 AI 语义匹配

未配置 AI 时，模糊搜索和自动匹配仍可完整使用，不需要 API Key。需要启用 AI 语义重排时，在仓库根目录创建本地配置文件：

```powershell
Copy-Item .env.example .env
```

编辑 `.env`，填入服务端 API Key：

```dotenv
OPENAI_API_KEY=你的服务端密钥
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=gpt-4.1-mini
OPENAI_TIMEOUT_MS=12000
```

- API Key 只由 Node.js 服务端读取，不会写入前端代码或返回浏览器；`.env` 已被 Git 忽略
- 服务端使用 Responses API 的结构化 JSON 输出，只发送标题、类别、地点、时间和描述等公开字段
- AI 只对本地模糊召回结果做相关性重排，不判断物品归属；联系方式、申请人信息和会话标识不会发送给模型
- 未配置密钥、调用超时、限流或上游失败时，系统会自动降级为本地模糊匹配
- `GET /api/ai/status` 只返回是否已配置、模型名称和服务提供方，不返回密钥

## 检查与构建

```powershell
npm run test           # 含「数据库调用是否都加了 await」与地名覆盖率的静态检查
npm run check:landmarks  # 只跑地名体检：72 条真实写法是否都落到正确地点
npm run typecheck
npm run build
```

`npm test` 需要本地数据库已启动（`npm run db:start`）。测试会为每个测试文件
新建一个独立库（`lf_test_*`），因此不会互相干扰，也不会污染 `lost_and_found`。

> 地名体检 `scripts/check-landmarks.mts` 存在的原因：单元测试只能守住
> 「已知地点要解析对」，**发现不了字典缺了哪些**。线上第一次部署时日志报
> 「仍有 3 条未能匹配到地点」，一查才发现字典里一个校门都没有 ——
> 东门、西门、南门、日晷、综合体育馆、游泳馆这些天天被写出来的地方
> 全都匹配不上，地图上就没有图钉。这个脚本把大批真实写法铺一遍，
> 既抓「缺地点」，也抓「认错地点」（后者更严重：会把用户指到校园另一头）。

> 静态检查 `scripts/check-await.mjs` 存在的原因：数据访问层从同步的
> `node:sqlite` 迁到了异步的 `mysql2`，而**漏加 `await` 不会报错**——
> 丢弃的 Promise 和 `.map()` 里返回的 Promise 都能通过类型检查。
> 症状是「删除返回 200 但记录还在」这类离原因很远的错误，所以用脚本兜住。

生产式单端口运行：

```powershell
npm run build
npm start
```

构建后由 Fastify 同时提供 API、上传文件和 `apps/web/dist` 中的前端页面，
默认地址为 <http://127.0.0.1:3001>。

容器化部署（微信云托管）用仓库根目录的 `Dockerfile`，配置说明见其文件头注释。

## 数据与图片

- MySQL 数据库：库名 `lost_and_found`（本地开发在 `127.0.0.1:3307`，
  数据文件在 `.devtools/mariadb-data/`）
- 上传图片目录（局域网模式）：`apps/api/uploads/`
- 云托管模式下图片存对象存储，不落容器磁盘——**云托管不支持挂载硬盘**
- 支持 PNG、JPEG、WebP；单张图片压缩后不得超过 1.5 MB
- 每次发布最多关联三张图片，当前 Web 表单只提供一张图片入口
- **启用门禁（默认）时不会自动写入演示数据**，数据库从空开始
- 关闭门禁（`LOGIN_REQUIRED=0`）后重启，若表为空则会写入演示数据

数据库连接由环境变量决定（`MYSQL_ADDRESS` / `MYSQL_USERNAME` /
`MYSQL_PASSWORD` / `MYSQL_DATABASE`），本地默认值见 `scripts/dev-mysql.mjs`。

> 注意上传目录位置由**启动时的工作目录**决定（`apps/api/uploads/`）。
> 请用 `npm run dev` 或 `npm run serve` 启动；不要从仓库根目录直接跑
> `tsx src/index.ts`，那会用另一个工作目录，表现为「上传的图片找不到」。

## 身份与边界

平台的身份以服务端会话（`Authorization: Bearer <token>`，30 天）或云托管注入的
openid 头为准。

- 门禁默认开启，未登录无法读写任何业务数据
- 云托管模式下身份直接来自 `X-WX-OPENID`，同一微信号可在不同设备上恢复到同一身份，
  自己的发布与申请不会丢
- 局域网模式下若未配 `WX_APPSECRET`，身份由设备临时 ID 派生，
  清除小程序数据或更换设备后**无法恢复**
- 没有密码找回、站内聊天、实时通知和地图功能
- 不提供物品保管、归属核验、交接见证或纠纷处理
- 认领申请只是一条联系线索，发布者和申请者需自行确认并完成线下交接
- 模糊搜索和自动匹配只整理公开文字线索，不是归属证明，也不能替代双方线下核验

## 校园地点字典（可在后台编辑）

用户只填地点文字（没在地图上选点）时，服务端会拿这段文字去**地点字典**里
查一个坐标，这样「附近」功能对老式上报也能起作用（来源记 `dictionary`，
界面上画成带内芯的估算图钉，不会冒充用户亲手选的点）。

这份字典**存在数据库里，可以在管理后台改**：

```
管理后台 → 地点字典
```

改完立刻生效（不需要重启服务），并且活过重新部署。

### 为什么是数据库而不是源码常量

字典原先只是 `apps/api/src/landmarks.ts` 里的一份常量数组。它有两个过不去的坎：

1. **改一次就要发一次版** —— 线上发现坐标偏了、或者漏了一栋楼，只能改源码
   再重新打包上传云托管；
2. 校园地点本身是**运营数据**（新楼启用、旧楼改名、食堂换招牌），不该只有
   程序员能动。

所以把它落成 `landmarks` 表，代码里的常量降级为**首次播种的默认值**：

- 服务端每次启动按 `id` 把代码里缺的地点补进表，**已存在的一律不动**；
- 于是管理员改过的坐标不会被默认值顶掉，代码里新增的默认地点也能自动出现；
- 管理员**删掉**的地点是**软删除**（写一个墓碑，不是真删行），所以下次部署
  不会被「补缺」逻辑复活，而且可以恢复。

> 墓碑这条不是设计洁癖，是踩出来的：第一版直接 `DELETE` 行，播种就认为
> 这个默认地点「缺」，下次启动把它插回来 —— 管理员删掉的地点过几天自己
> 复活，而且只在重新部署后才出现。

### 相关文件

| 文件 | 作用 |
|---|---|
| `apps/api/src/landmarks.ts` | 匹配算法（归一化、打分、阈值）+ **默认地点常量** |
| `apps/api/src/landmark-store.ts` | 表的读写、播种、进程内缓存、软删除 |
| `apps/api/src/db.ts` | `landmarks` 表结构 + 建表/补列的增量迁移 |
| `apps/web/src/components/LandmarksPanel.tsx` | 管理后台的编辑界面 |
| `scripts/qa-landmarks-ui.mjs` | 无头 Chrome 走一遍界面的手动验收脚本 |

### 手动界面验收

`npm test` 覆盖了接口与存储逻辑，但**界面是否真的能用**不在其中。
以下脚本用无头 Chrome 走一遍登录、切页、越界拦截、保存、立刻生效：

```powershell
# 先指向一个可写的测试库起 API
$env:MYSQL_DATABASE='lost_and_found_test'; $env:ADMIN_TOKEN='qa-console-token-1234567890'
$env:LOGIN_REQUIRED='0'; $env:PORT='3100'; $env:SEED='1'
npm run dev -w @guixun/api

# 另开一个终端
node scripts/qa-landmarks-ui.mjs
```

它**没有**接进 `npm test`：它需要装了 Chrome 的图形环境，接进去会让没有
浏览器的机器上整片变红，而红的理由与代码无关 —— 那种红灯会训练人忽略
测试结果，比不跑更糟。

## 浏览器验收

项目提供针对系统 Chrome 的界面检查与业务闭环脚本。先启动开发服务，再运行：

```powershell
python frontend-qa\run_system_chrome_qa.py --url http://127.0.0.1:5173
python frontend-qa\e2e_flow.py
```

报告输出到 `frontend-qa/reports/`，截图输出到 `frontend-qa/browser/` 和 `frontend-qa/e2e/`。

小程序结构和事件绑定检查：

```powershell
npm run validate:miniapp
```
