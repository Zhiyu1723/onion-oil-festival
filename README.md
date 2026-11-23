# 归寻：校园失物招领信息板

一个面向校园场景的失物招领 MVP。系统只负责集中发布、检索和转交联系申请，不保管物品，也不判断物品归属。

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
- AI 只对本地模糊召回结果做相关性重排，不判断物品归属；联系方式、申请人信息和临时用户 ID 不会发送给模型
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

## 临时身份与边界

当前身份由浏览器 `localStorage` 中的随机 ID 表示。它不要求注册或登录，适合短期活动或演示。

- 清除浏览器数据、使用无痕窗口或更换设备后，原身份无法恢复
- 没有密码找回、账号迁移、站内聊天、实时通知和地图功能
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
