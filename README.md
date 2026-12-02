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
- 公开页面不返回发布者完整联系方式；申请联系方式仅由发布者在自己发布的信息下查看
- 自带四条演示数据，数据库首次创建时自动写入

## 技术栈

- Node.js 24（SQLite 使用 Node 内置的 `node:sqlite`）
- Fastify 5
- React 19、Vite 8、TypeScript
- 原生微信小程序、WXML、WXSS、TypeScript
- npm workspaces

## 本地运行

需要先安装 Node.js 24 或更高版本。

```powershell
npm install
npm run dev
```

启动后访问：

- Web：<http://127.0.0.1:5173>
- API：<http://127.0.0.1:3001>

开发模式下 Vite 会把 `/api` 和 `/uploads` 代理到 API 服务。

## 微信小程序

小程序源码位于 `apps/miniapp`，复用现有 Fastify API、SQLite 数据库和 AI 匹配逻辑。

1. 启动 API：`npm run dev -w @guixun/api`（默认监听 `0.0.0.0:3001`，真机需要）
2. 打开微信开发者工具，选择“导入项目”
3. 项目目录选择 `apps/miniapp`
4. 本地调试可使用测试号；正式发布前在开发者工具中替换为自己的 AppID
5. 在“详情 → 本地设置”中勾选“不校验合法域名”，开发版才能访问 HTTP 地址

**真机调试**：手机上的 `127.0.0.1` 指向手机自身，需要先写入电脑的局域网地址：

```powershell
npm run miniapp:lan        # 探测本机局域网 IP 并写入，同时验证连通性
npm run miniapp:lan:clear  # 发布前清空，避免体验版继续指向局域网 IP
```

校园网常启用客户端隔离（如 `Tsinghua-Secure`），此时同一 WiFi 下的设备无法互相访问，
需改用手机热点或普通路由器。完整排查步骤见 `apps/miniapp/README.md`。

更完整的导入、域名和限制说明见 `apps/miniapp/README.md`。

## 登录身份

小程序通过 `wx.login` 换取服务端会话，所有请求带 `Authorization: Bearer <token>`，
有效期 30 天并支持静默重登。服务端有两种模式，由环境变量自动切换，客户端无需改动：

- 配置了 `WX_APPID` 与 `WX_APPSECRET`：调用微信 `code2Session` 换取真实 `openid`
- 未配置（默认）：由设备临时 ID 派生稳定身份，整条链路可完整联调

首次登录会把旧匿名身份名下的发布与申请迁移到新身份，用户不会丢失“我的记录”。
`AppSecret` 只由服务端读取，不会下发到小程序。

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
npm run test
npm run typecheck
npm run build
```

生产式单端口运行：

```powershell
npm run build
npm start
```

构建后由 Fastify 同时提供 API、上传文件和 `apps/web/dist` 中的前端页面，默认地址为 <http://127.0.0.1:3001>。

## 数据与图片

- SQLite 数据库：`apps/api/data/lost-and-found.sqlite`
- 上传图片目录：`apps/api/uploads/`
- 支持 PNG、JPEG、WebP；单张图片压缩后不得超过 1.5 MB
- 每次发布最多关联三张图片，当前 Web 表单只提供一张图片入口
- 删除数据库文件后，下次启动会重新生成四条演示数据

## 身份与边界

Web 版的身份由浏览器 `localStorage` 中的随机 ID 表示；小程序通过 `wx.login` 获取服务端会话，
清除小程序数据或更换设备后，小程序侧可用微信身份恢复，Web 版则无法恢复。

- Web 版清除浏览器数据、使用无痕窗口或更换设备后，原身份无法恢复
- 服务端未配置 `WX_APPID` / `WX_APPSECRET` 时，小程序也退化为设备级临时身份，同样无法跨设备恢复
- 没有密码找回、站内聊天、实时通知和地图功能
- 不提供物品保管、归属核验、交接见证或纠纷处理
- 认领申请只是一条联系线索，发布者和申请者需自行确认并完成线下交接
- 模糊搜索和自动匹配只整理公开文字线索，不是归属证明，也不能替代双方线下核验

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
