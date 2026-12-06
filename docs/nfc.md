# NFC 个人物品与小程序内读卡

## 当前实现模式（个人主体可用）

微信的「**NFC 标签打开小程序**」是**独立于基础 NFC 能力的额外能力**：它要求小程序
完成硬件设备接入、申请并通过该能力审核、取得 `model_id`，而个人主体通常**看不到这个申请入口**。

因此本项目采用**小程序内读卡**模式，不依赖 `model_id`：

1. **物主**：在「NFC」页录入物品 → 把空白 NDEF 标签贴近手机 → App 写入内容。
2. **拾获者**：打开小程序 →「NFC」页 →「读取一张标签」→ 贴一下标签 → 进入预填物品的招领页。

标签里写入的是**一串随机凭证对应的链接**（`gxf_` + 32 字节随机数），
小程序读到后**在本地解析**出凭证再跳转，所以那个链接**不需要能打开**。

> **和「碰一碰自动拉起」的差别**：那种方式下拾获者贴一下标签、微信自动打开小程序，
> 不需要先打开小程序。本模式要求拾获者**先进入小程序**再贴卡。
> 因此标签上建议同时印二维码：安卓用 NFC、iPhone 扫码。

### 为什么明显是 Android 限定

官方文档写明 NFC 基础能力「支持平台：**Android**」，且微信的 `Ndef.writeNdefMessage`
**不支持 iOS 写入**。所以录入（写卡）必须用安卓/鸿蒙手机；iOS 只能读，
且需要系统横幅中转一次。

## 如果以后拿到了 model_id

代码**不需要重写**：配好下面三项后，`write-payload` 会自动改回生成官方 NFC 专用 Scheme，
标签就从「小程序内读卡」升级为「碰一下自动拉起」。

```dotenv
WX_APPID=你的小程序AppID
WX_APPSECRET=你的小程序AppSecret
WX_NFC_MODEL_ID=设备管理页分配的model_id
WX_NFC_ENV_VERSION=release
```

`AppSecret` 只能放服务端 `.env` 或云托管环境变量，绝不能写入小程序源码。修改后重启 API。
真机联调可临时将 `WX_NFC_ENV_VERSION` 设为 `trial`；切换版本后需要**重新写卡**，
但**已经写好的标签不会被自动改掉**（见下节「标签稳定性」）。

官方文档：

- [NFC 标签打开小程序](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/NFC.html)
- [generateNFCScheme 服务端接口](https://developers.weixin.qq.com/miniprogram/dev/server/API/qrcode-link/url-scheme/api_generatenfcscheme.html)
- [wx.getNFCAdapter](https://developers.weixin.qq.com/miniprogram/dev/api/device/nfc/wx.getNFCAdapter.html)
- [Ndef.writeNdefMessage](https://developers.weixin.qq.com/miniprogram/dev/api/device/nfc/Ndef.writeNdefMessage.html)

## NDEF 标签格式

`apps/miniapp/miniprogram/utils/nfc.ts` 生成两条记录：

1. **URI Record**：`type = 0x55`，payload 首字节 URI code 为 `0x00`，后接标签链接——取得
   `model_id` 时是 `weixin://...` 的官方 NFC Scheme，否则是自带凭证的
   `https://nfc.guixun.local/t/<凭证>`。
2. **Android Application Record (AAR)**：`type = android.com:pkg`，payload 为 `com.tencent.mm`。

安卓需要 AAR 才会拉起微信；iOS 只读取 URI Record。`writeNdefMessage` 的 `records` 不暴露 TNF 参数，TNF 由微信根据记录类型生成，**AAR 的最终识别必须在真实安卓微信上验收**，单元测试只能验证记录字节和调用流程。

写入前会读取已有 URI：如果已绑定其他链接，将拒绝覆盖；同一链接可以重写。请使用可写 NDEF 标签，不要使用公交卡、门禁卡或只读标签。

### 标签稳定性（容易被忽略但很要紧）

`nfc_assets.launch_scheme` **同时是读卡时用来查物品的键**（`/api/nfc/resolve?scheme=`）。
一旦标签已经写出去，改这个字段就等于让那张实物标签立刻失效。所以：

- 写卡状态已是 `written` → `write-payload` **原样返回，绝不改写**，即使带 `?refresh=1`；
- 还没写过 → 允许生成或刷新，避免把 `trial` 期的 Scheme 长期留在标签上。

这条不变量由**服务端**守住，而不是靠调用方记得不要传 `refresh`。
`launch_scheme` 只有 `write-payload` 一处会写，编辑物品资料不会碰它，
所以改名称/类别/特征**不需要重写标签**。

## 真机验收

1. 按根目录 README 启动数据库和 API，并用 `npm run miniapp:lan` 配置手机可访问的地址，或按云托管文档部署。
2. 微信开发者工具导入 `apps/miniapp`，使用真实 AppID，点击「真机调试」。
3. 在安卓/鸿蒙手机上开启 NFC，进入「NFC → 录入 NFC 物品」。
4. 填写资料，点击「保存并写入 NFC 标签」，把空白 NDEF 标签贴近手机背部直至成功。
5. 用**另一部手机、另一微信账号**打开小程序，进入「NFC」页点「读取一张标签」，
   贴一下那张标签，应进入预填了物品名称与特征的招领页。
   - 若已拿到 `model_id`（官方模式），此时也可以直接碰一下标签、由微信自动拉起小程序。
6. 填写拾获信息并发布。物主的 NFC 物品状态变为「有招领」，列表出现关联帖子。
7. 物主进入帖子，提交认领/联系申请；拾获者在「我的记录」中查看联系方式并完成线下核验。
8. 物主标记「已找回」后，标签解析返回 409，不再接受新的招领。
9. 解绑后旧标签返回 404；已存在的公开招领帖子保留，但不再关联物品。

微信开发者工具不能模拟 NFC 硬件，**写入与读取都必须在真机上验收**。
可点击物品卡片的「预览拾获页」检查页面和接口，但这不是 NFC 验收。
iOS 可系统读取标签，**微信 `Ndef.writeNdefMessage` 不支持 iOS 写入**，录入请使用安卓/鸿蒙手机。

## 数据与权限边界

- `nfc_assets` 保存个人物品、随机凭证、标签链接、状态和写入状态；`items.nfc_asset_id` 保存招领帖子的关联。
- 标签只携带随机凭证，不写物主姓名、openid、手机号或住址；凭证是随机 32 字节，无法被猜出。
- 公开解析接口不返回 `ownerUserId`、物主联系方式或管理字段；个人物品列表也不下发原始凭证和标签链接。
- 落库的标签链接不是公开可访问的网页（见文首「当前实现模式」），所以碰一下不会在浏览器里泄露凭证。
- 管理接口要求当前用户就是物主；NFC 招领只能是 `found`，物主不能替自己的物品发布拾获信息。
- 同一拾获者对同一物品只能发布一条，数据库唯一索引防止并发重复。
- 招领帖子的物品名称、类别和物主公开特征由服务端按绑定资料生成，不能由客户端篡改关联含义。
- 解绑会删除 `nfc_assets` 行，所以旧标签按凭证解析会返回 404；已发布的公开招领帖子保留。
- NFC 标签可被复制，不能作为物品归属证明。系统只整理线索，双方仍需线下核验。

## 主要接口

| 接口 | 用途 |
|---|---|
| `POST /api/nfc-assets` | 创建个人物品并取得标签写入内容 |
| `GET /api/me/nfc-assets` | 物主列表及关联招领 |
| `GET /api/me/nfc-assets/:id` | 读取自己的物品 |
| `PUT /api/me/nfc-assets/:id` | 编辑资料 |
| `POST /api/me/nfc-assets/:id/write-payload` | 取得写入内容（官方 Scheme 或降级链接）与 AAR |
| `POST /api/me/nfc-assets/:id/confirm-write` | 真实写卡成功后确认状态 |
| `POST /api/me/nfc-assets/:id/status` | 标记使用中、丢失或找回 |
| `DELETE /api/me/nfc-assets/:id` | 解绑并撤销旧标签 |
| `GET /api/nfc/resolve` | 用 token 或标签链接解析公开物品资料 |
| `POST /api/items`（带 `nfcToken`） | 创建关联 NFC 物品的招领帖子 |

旧数据库启动时会自动补 `items.nfc_asset_id` 与防重复唯一索引，并创建 `nfc_assets` 表，无需手工执行 SQL。

## 检查

```powershell
npm run typecheck
npm run validate:miniapp
npm test
```

`apps/miniapp/test/nfc.test.ts` 覆盖 NDEF 字节、URI 解码、坏数据、覆盖保护、超时与重复回调；
`apps/api/test/nfc.test.ts` 覆盖权限、写入状态、**未配置 model_id 时的降级写卡与读回**、
「已写卡的标签不会被换掉」这条不变量、解析、关联招领、防重复、找回、解绑和微信 API 请求。

**硬件写入与读取不在自动化测试范围内**，必须在真实安卓手机上验收：
开发者工具不能模拟 NFC 硬件，「写进去的链接能不能读回来」只有真机能证明。
