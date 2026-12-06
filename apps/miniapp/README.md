# 宝贝回家微信小程序

原生微信小程序客户端，复用仓库现有 Fastify API。当前实现：

- 公开信息检索、类型筛选、类别/地点/日期筛选
- 本地模糊匹配与服务端 AI 语义重排
- 发布寻物或招领信息
- 相机拍照或相册选图，最多上传 3 张参考图片
- 物品详情与相反类型自动匹配
- 提交联系申请
- 查看我的发布、收到的申请和提交过的申请
- 发布者标记已联系、关闭信息
- NFC 个人物品录入、NDEF 写入、管理、丢失/找回与解绑
- 碰一碰进入预填物品的招领页，并查看物主关联招领

## NFC 配置与真机限制

NFC 页面位于 `pages/nfc` 与 `pages/nfc-edit`，读写封装位于 `utils/nfc.ts`。系统碰一碰启动必须使用微信 `generateNFCScheme` 和设备 `model_id`，并写入 URI Record 与安卓 AAR（`com.tencent.mm`）。请先按 [../../docs/nfc.md](../../docs/nfc.md) 完成微信后台和服务端配置。

- 安卓/鸿蒙真机可写入；微信开发者工具不能模拟硬件。
- iPhone 可系统碰一碰，但 `Ndef.writeNdefMessage` 不支持 iOS 写入。
- 未配置微信能力时可以保存资料，但标签保持待写入，界面不会假报成功。
- 「预览拾获页」只验证页面与接口，不能代替 NFC/AAR 真机验收。

## 导入微信开发者工具

1. 安装微信开发者工具。
2. 在仓库根目录运行 `npm run dev -w @guixun/api`。
3. 打开微信开发者工具，选择“导入项目”。
4. 项目目录选择本目录 `apps/miniapp`。
5. 本地体验可先使用测试号；需要真机预览、上传或发布时，将 `project.config.json` 中的 `touristappid` 替换为真实 AppID。
6. 在开发者工具的“详情 → 本地设置”中勾选“不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书”，以便开发版访问 `http://127.0.0.1:3001`。

开发者工具生成的 `project.private.config.json` 已被 Git 忽略。

## 真机调试（局域网）

手机上的 `127.0.0.1` 指向手机自身，因此真机调试必须让小程序访问电脑在局域网中的地址。

1. 让电脑与手机连接**同一个局域网**（同一 WiFi）。
2. 在仓库根目录探测并写入本机地址：

   ```powershell
   npm run miniapp:lan
   ```

   脚本会按可能性排序列出本机所有局域网 IPv4 地址，把最可能可用的那个写入
   `miniprogram/config.local.ts`，并立即请求一次 `/api/health` 验证连通性。
   需要手动指定时用 `node scripts/miniapp-lan.mjs --ip 192.168.1.20`。

3. 启动 API。默认监听 `0.0.0.0:3001`，手机才访问得到：

   ```powershell
   npm run dev -w @guixun/api
   ```

   想同时看地址和健康状态，可以运行 `npm run dev:lan`。

4. 在开发者工具中点击“预览”，用手机扫码。

**发布上线前记得清空本地地址**，否则体验版/正式版会继续指向局域网 IP：

```powershell
npm run miniapp:lan:clear
```

### 手机连不上时按顺序排查

1. **校园网客户端隔离**：`Tsinghua-Secure`、`eduroam` 这类大型校园网常启用客户端隔离，
   同一 WiFi 下的设备之间无法互相访问。此时改用手机热点让电脑连接，或用一台普通路由器组网。
   最快的判定方法是在手机浏览器里直接打开 `http://<电脑IP>:3001/api/health`，
   能看到 JSON 才说明网络通了。
2. 确认 API 已启动且监听 `0.0.0.0`，而不是 `127.0.0.1`。
3. 电脑 IP 变了（DHCP 重新分配）时重新运行 `npm run miniapp:lan`。
4. 仍不通再检查 Windows 防火墙是否放行 Node.js 入站（需管理员权限）：

   ```powershell
   New-NetFirewallRule -DisplayName "Guixun API 3001" -Direction Inbound -Protocol TCP -LocalPort 3001 -Action Allow
   ```

5. 开发者工具必须勾选“不校验合法域名”，开发版才能访问 HTTP 地址。

## API 地址

地址解析优先级集中在 `miniprogram/config.ts`，从高到低：

1. `miniprogram/config.local.ts` 中的 `localApiBaseUrl`（真机调试时由脚本写入，已被 Git 忽略）
2. 本地缓存 `api-base-url`（调试期临时切换，无需重新编译）
3. `API_BASE_URLS` 中按环境区分的地址：

```ts
develop: "http://127.0.0.1:3001"
trial / release: "https://replace-with-your-api.example.com"
```

正式发布前必须把 `trial` 与 `release` 换成真实 HTTPS 域名，并确认
`isPlaceholderApiBaseUrl()` 不再返回 `true`。真机调试可改成电脑局域网 IP；
正式发布必须改为 HTTPS 域名。

上线前需要在小程序后台的“开发 → 开发设置 → 服务器域名”中配置：

- request 合法域名：API 域名
- downloadFile 合法域名：API 域名，用于加载 `/uploads/` 图片
- uploadFile 合法域名：当前版本通过 `wx.request` 上传 base64，可不配置；后续改用 `wx.uploadFile` 时需要

域名必须使用 HTTPS，并完成所需备案。

## 登录与身份

小程序启动后调用 `wx.login` 取得 code，向 `POST /api/auth/login` 换取会话令牌，
之后所有请求都带 `Authorization: Bearer <token>`。令牌与过期时间保存在本地缓存，
有效期 30 天；服务端返回 401 时会自动清掉本地令牌并静默重登一次。

服务端有两种模式，由环境变量决定，**客户端代码不需要任何改动**：

| 模式 | 触发条件 | 行为 |
| --- | --- | --- |
| `wechat` | 配置了 `WX_APPID` 与 `WX_APPSECRET` | 调用微信 `code2Session` 换取真实 `openid`，按 openid 建立身份 |
| `development` | 未配置密钥（默认） | 由设备临时 ID 派生稳定身份并签发会话，整条链路可完整联调 |

配置方式是在仓库根目录的 `.env` 中填入：

```dotenv
WX_APPID=你的小程序AppID
WX_APPSECRET=你的小程序AppSecret
```

`AppSecret` 是服务端密钥，绝不能写进小程序代码或提交到仓库。
`GET /api/auth/status` 只返回是否已配置、AppID 后四位和当前模式，不返回密钥。

启动日志会直接打印当前登录模式，方便确认配置有没有生效：

```
登录模式：开发模式（已读取 AppID 尾号 7921，但缺少 WX_APPSECRET）
登录模式：微信 code2Session（AppID 尾号 7921）
```

只填了 `WX_APPID` 而漏填 `WX_APPSECRET` 时，状态接口与启动日志都会明确指出
缺的是 `WX_APPSECRET`，不需要靠猜。**改动 `.env` 后必须重启 API** 才会切换。

微信 `code2Session` 调用失败（网络不通、超时、code 已失效等）时，
`POST /api/auth/login` 返回 `502` 与错误码 `WECHAT_LOGIN_FAILED`，
原始原因只写入服务端日志，不会回传给客户端。

首次登录时，若本地已存在旧的匿名设备身份，服务端会把该身份名下的发布与申请
迁移到新身份下，用户不会因为接入登录而丢失“我的记录”。

## 隐私保护

小程序采集物品照片与联系方式，属于个人信息，因此：

- `app.json` 中开启了 `__usePrivacyCheck__`；
- `components/privacy-gate` 在当前全部五个页面都注册，用户轻触
  `<button open-type="agreePrivacyAuthorization">` 后才继续调用隐私接口；
- 弹窗内提供《用户隐私保护指引》入口。

### 三条关键实现约束

以下依据 `miniprogram-api-typings` 中的官方说明逐条核对过，不是凭印象写的：

1. `resolve({ event: 'agree' })` **必须**带 `buttonId`，且该 id 必须属于一个
   **真实被用户点过**的 `<button open-type="agreePrivacyAuthorization">`。
   基础库会校验按钮是否被点击过，所以在 JS 里直接判定「用户已同意」是无效的。
   （`resolve({ event: 'disagree' })` 不需要 `buttonId`。）
2. 触发 `onNeedPrivacyAuthorization` 的隐私接口会进入 **pending** 状态，
   开发者调用 `resolve` 之后才会继续。注册了监听却不 resolve，接口会一直挂住。
3. `wx.onNeedPrivacyAuthorization` 是**覆盖式注册**（重复注册只有最后一次生效），
   而**多个隐私接口可以同时处于 pending**。

由此得出两个实现决定：

- **监听只在 `app.ts` 里注册一次**。若改由各页面的组件在 `attached` 里注册，
  每次进入新页面都会覆盖前一个，返回旧页面后监听就不再属于它。
- **待处理回调保存在队列里**（`utils/privacy-queue.ts`），而不是单个变量。
  用单槽位会让先触发的接口永远无法被结算——这个缺陷有 6 个单元测试守着，
  并且验证过：改回单槽位行为时有 2 个用例会失败。

### 后台声明需要与代码一致

提交审核前，需要在小程序后台“设置 → 服务内容声明 → 用户隐私保护指引”中
填写实际采集的信息类型。**后台声明与代码行为必须一致**，否则审核会卡。
按当前代码，需要声明的是：

| 采集项 | 触发时机 | 存在哪里 | 是否公开 |
| --- | --- | --- | --- |
| 相册 / 相机拍摄的物品照片 | 用户主动点“拍照”或“相册” | 服务端 `uploads/` 目录 | 公开（仅图片，不含联系方式） |
| 用户填写的联系方式 | 发布信息或提交认领申请时 | 服务端数据库 | **不公开**，仅发布者可见 |
| 微信 `openid` | 首次登录时由 `wx.login` 换取 | 服务端 `users` 表 | 不公开，且不下发给前端以外的主体 |

其他说明：

- `app.json` 只申请了 `scope.camera`（用于拍摄物品照片）。
  `wx.chooseMedia` 由微信自行处理相册权限，无需在 `permission` 中声明；
- 联系方式不会出现在任何公开接口的响应中。`GET /api/items/:id` 的
  `ownerContact` 字段只对发布者本人返回，他人与匿名访问都会得到 `null`；
- 会话令牌（`Bearer`）与 `openid` 都不会被发送给 AI 服务，AI 重排只接收
  标题、类别、地点、时间、描述等公开字段。

## 当前边界

- 不保管物品、不判断物品归属
- 不提供站内聊天、实时通知或地图
- 图片识别补全物品信息尚未接入；当前已完成相机/相册采集和上传的基础链路
- 已发布信息支持编辑与删除：`pages/edit` 提供表单，服务端 `PUT /api/items/:id`
  与 `DELETE /api/items/:id` 校验发布者身份
- 未进行真机、上线审核或生产 HTTPS 域名配置

## 检查

```powershell
npm run typecheck
npm run validate:miniapp            # 结构与开发期提示
npm run validate:miniapp:release    # 发布前检查，有待办项时以非零码退出
npm test
```

`validate:miniapp` 会检查页面和组件文件完整性、JSON、WXML 标签闭合、数据绑定括号、资源路径、WXSS 花括号与事件处理函数绑定。

它还会拦下三类**微信不会报错、只在真机上表现为「这里是空的」或「样式丢了」**的问题：

| 检查 | 抓什么 | 后果 |
| --- | --- | --- |
| 数据绑定 | `{{ }}` 里引用了脚本中不存在的变量 | 渲染成空白 |
| 组件属性 | 给组件传了它没在 `properties` 里声明的属性 | 属性永远为空 |
| CSS 变量 | `var(--x)` 引用了未定义的变量 | 样式静默失效 |

例如把 `{{items.length}}` 写成 `{{itmes.length}}`，或给 `<item-card>` 传 `itme` 而不是 `item`，
微信都不会报错 —— 这类拼写错误只有真机上才看得出来，现在会在校验阶段直接失败。
`var(--x, fallback)` 自带兜底，因此只提示不报错。

它同时会扫出一类容易漏掉的发布事故：**本机地址被编译进小程序包**。

`apps/miniapp/miniprogram/config.local.ts` 由 `npm run miniapp:lan` 生成，里面是开发机的局域网 IP。这个文件虽然被 Git 忽略，但**会被一起打包**——忘记清空就上传体验版，用户会连到一个他们根本访问不到的地址。因此：

- 默认模式（`validate:miniapp`）只提示，不影响开发流程；
- `--release` 模式（`validate:miniapp:release`）把它当作阻塞项，并额外检查
  体验版/正式版地址是否仍是占位域名、`appid` 是否还是测试号。

> **不要用「像不像本机地址」来判断这个文件。** 局域网地址不一定是 RFC1918
> 私网段——校园网、公司网常分配公网地址，本项目实测就是 `101.5.205.116`。
> 早期版本只按 `10./172.16-31./192.168.` 匹配，于是这个地址**完全没被报出来**，
> 安全检查静默放行，而文件照样会被打包。
> 现在判据改成「`localApiBaseUrl` 有没有值」：只要非空，就说明
> `miniapp:lan:clear` 没执行过。

发布前按顺序执行：

```powershell
npm run miniapp:lan:clear
npm run validate:miniapp:release
```

### 在真实工具链里编译并运行（可选）

静态检查能保证结构与绑定正确，但无法替代真实运行。开启开发者工具的
「服务端口」后，可以让工具打开项目、真实编译，并进一步用自动化接口
真正「跑」一遍小程序：

```
开发者工具 → 设置 → 安全设置 → 打开「服务端口」
```

```powershell
npm run wechat:verify     # 打开项目并触发真实编译
npm run wechat:auto       # 启动自动化接口（端口 9420），需保持运行
npm run wechat:runtime    # 真实执行：wx API、页面数据、截图
```

以上都在**电脑上**运行。要在**手机**上跑，用预览二维码：

```powershell
npm run wechat:preview    # 生成真机预览二维码（终端直接显示）
```

预览脚本会先把「当前将被打进包的 API 地址」打印出来，因为这里有**目前唯一
无法在电脑上判定的风险点**：

- `project.config.json` 里已设 `urlCheck: false`，所以**开发者工具里**
  可以访问 `http://` 和局域网地址；
- 但手机上的**预览包**是否同样放行，微信的策略随版本变化，**只能扫码后才知道**。

若手机上报「不在以下 request 合法域名列表中」，说明预览包强制校验域名，
当前用的局域网 HTTP 地址在真机上走不通。此时有三条路：

1. **HTTPS 隧道**：用 `cloudflared` / `ngrok` 之类把本机 3001 端口暴露成
   公网 HTTPS 地址，再把它填进 `config.local.ts`；
2. **备案域名 + HTTPS**：填后台「服务器域名」，这就是正式的体验版/发布路径；
3. **真机调试**（而非预览）：在开发者工具里用「真机调试」而非「预览」，
   该模式会带上 `urlCheck: false` 等本地设置。

### 手机上连不上时，先看「我的」页面

真机排查最难受的一点是**看不到请求了哪个地址**。因此「我的」页面顶部有一块
连通性自检，进入页面就会自动探测一次 `/api/health` 并显示：

- **实际请求的完整地址**（可点击「复制地址」发出来）
- 连接结果与原因，例如「请求超时，手机可能不在同一网络」
  「域名未通过校验（预览/体验版可能要求 HTTPS 且域名已在后台配置）」

这块 UI 是刻意不复用 `request()` 的：`request()` 要求先登录，而登录本身也要
联网，连不上时会给出更难定位的错误。自检直接打 `/api/health`，不需要身份。

排查顺序建议：先在手机浏览器打开自检里显示的那个地址——
能打开说明网络通，问题在小程序侧（域名校验）；打不开说明是网络问题。

> `cli preview` 必须传**绝对路径**，否则会报
> 「请检查 project.config.json 是否存在及是否有效」且 AppID 显示为 `undefined`；
> 另外 `cli.bat` 位于 `C:\Program Files (x86)\...`，走 shell 时路径必须加引号。
> 这两点都已在 `scripts/wechat-preview.mjs` 里处理。

`wechat:runtime` 会在真实运行环境里验证这些事（共 23 项）：

- 小程序能启动、`wx.login` 能拿到 code（真实微信登录的前提）
- 首页通过**真实网络请求**取到列表（客户端 → API 打通）
- 运行环境能直连后端 API（`GET /api/health` 返回 200）
- 「我的」「发布」「详情」页面都能打开并载入数据
- 运行环境已持有会话令牌（登录链路的产物）
- **完整写链路**：上传图片 → 发布 → 读回（含 `ownerContact`）→ 编辑 → 删除 → 确认删除后不可读
- **认领链路与联系方式保护边界**：非发布者（申请者与匿名）读不到 `ownerContact`、
  可提交认领、重复认领返回 409、发布者能看到申请及其联系方式（走 `/api/me/items`，
  与「我的」页面一致）、无请求体 POST（标记已联系）可用
- 抓取一张真实渲染画面，存为 `runtime-home.png`

> 反复运行本检查会撞上服务端限流：**创建条目的限额是按用户计的**，
> 而小程序缓存的会话不会变，所以同一个身份很快用完 6 次/10 分钟。
> 被限流时脚本标记为跳过而不是失败（限流本身在生效，不是缺陷）。
> 想立刻重跑，可以清掉小程序的会话，让它以新身份登录
> （键名与 `utils/session.ts` 中的常量一致）：
>
> ```js
> wx.removeStorageSync("guixun-session-token");
> wx.removeStorageSync("guixun-session-expires");
> wx.removeStorageSync("guixun-anonymous-user-id");
> ```
>
> 注意：**重启 API 会一并清空限流计数**，所以重启后能立即重跑一轮。

写链路会打**`config.local.ts` 里当前配置的地址**（脚本会自己读取该文件）。
因此跑过 `npm run miniapp:lan` 之后，这一段验证的就是**真机将要走的那条路**：
局域网地址上的上传、发布、编辑、删除全部可用，而不是只测了回环地址。
地址不可达时会标记为跳过并提示（换了网络环境、或没启动服务），不当成缺陷。

> 有一类问题这台检查也覆盖不到：自动化接口不暴露
> `wx.getFileSystemManager()` 与 `wx.getImageInfo`（调用会超时或报
> `Uncaught [object Object]`），因此**图片格式识别（MIME）在真机上的表现
> 仍未验证**。相关逻辑有单元测试守住字节嗅探部分，但
> 「`wx.getImageInfo` 对真实照片返回什么 `type`」只能真机确认。

### 图片格式识别：不猜格式

`utils/image-format.ts` 的 `resolveImageMime` 负责决定发给服务端的 MIME，
服务端据此决定存成 `.png` / `.jpg` / `.webp`。判定顺序是
`wx.getImageInfo().type` → 按真实字节嗅探。

**两者都识别不出来时返回 `null`，由调用方明确拒绝这张图片**，
而不是退回 `image/jpeg`。原因是后者的失败方式很隐蔽：GIF / HEIC 之类的字节
被标成 `image/jpeg` 后，服务端会照此存成 `.jpg`，但文件内容并不是 JPEG，
页面上就是一张打不开的图——而且从上传到渲染全程没有任何报错。
静默产出坏图，比明确提示「请换一张图片」要糟得多。

已知取舍：该策略以 `getImageInfo` 的报告为准，不会再拿字节去校验它
（有测试记录这一行为）。极少数情况下微信若对某个格式报错却仍能正常显示，
这张图会被拒绝并提示换图，用户可换一张继续。

> 写链路这一段走的是小程序自己使用的 `wx.request`，因此能验证客户端**实际
> 发出的请求**服务端是否接受——单元测试用的 `app.inject` 与本地 `fetch`
> 都覆盖不到这一层。已经靠它抓到一次「单元测试全绿但真机必失败」的问题：
> **`wx.request` 在没有请求体时会自动补上 `content-type: application/json`
> 并带 `content-length: 0`**（用回声服务器实测确认），Fastify 默认的 JSON
> 解析器遇到空内容会抛 `FST_ERR_CTP_EMPTY_JSON_BODY`，把 DELETE 判成 400，
> 表现为「删除自己发布的信息失败」。修法是服务端把「空内容」视为「没有请求体」
> （格式错误的 JSON 仍然照常拒绝）。

> 服务端口默认关闭，且只能在这个图形界面里开启（命令行无法代劳）。
> 自动化接口只实现了少数方法：`App.navigateTo` / `App.reLaunch` 均未实现，
> 导航需要用 `App.callWxMethod({ method: "reLaunch", args: [{ url }] })`；
> `Page.callMethod` 也不可用。这些限制已写在 `scripts/wechat-runtime-check.mjs` 里。

真机验证仍然只能用工具右上角「预览」扫码完成——自动化接口运行的是模拟器，
不能替代真机上的权限与隐私授权行为。

**隐私授权无法在模拟器中验证。** 模拟器里 `wx.getPrivacySetting()` 返回
`needAuthorization: false`（授权状态存在微信账号上，`clearStorageSync` 也清不掉），
因此 `onNeedPrivacyAuthorization` 不会触发，授权弹窗根本不会出现。
要验证弹窗与 `agreePrivacyAuthorization` 按钮，必须在真机上用一个从未授权过的账号。

**模拟器卡住时**（页面已注册但 `Page.getData` 报 `page node not found`、
截图取不到数据），是 WebView 处于失效状态，重新编译不一定能恢复。按顺序执行：

```powershell
# 关闭项目并退出 IDE，再重新启动自动化
& "<工具目录>\cli.bat" close --project "<项目路径>"
& "<工具目录>\cli.bat" quit
npm run wechat:auto
```

这一步实测有效：同样的命令在重启前 6 项失败、重启后 11 项全部通过。

