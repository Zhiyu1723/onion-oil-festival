# NFC 个人物品与碰一碰招领

## 已实现的用户流程

1. 物主在底部「NFC」页录入名称、类别、公开辨认特征和可选照片。
2. 服务端生成随机标签凭证，并调用微信 `generateNFCScheme` 生成 NFC 专用 Scheme。
3. 物主用安卓/鸿蒙手机微信把 Scheme 与 Android AAR 写入 NDEF 标签；只有写卡成功后，物品才从 `pending` 变为 `written`。
4. 物主可随时编辑资料、标记丢失/找回、重写或解绑标签。编辑资料不需要重写标签。
5. 拾获者碰一碰后进入 `pages/publish/index?nfc=<随机凭证>`，页面固定为「招领」并带入物品资料；拾获者补充地点、时间、描述、照片和自己的联系方式。
6. 招领仍使用原项目的公开帖子与联系申请闭环。物主在「NFC 物品管理」中看到关联招领，进入详情后可向拾获者提交联系申请。

## 微信后台前提（不能用普通 URL Link 替代）

碰一碰拉起小程序使用的是微信官方的 **NFC 专用 Scheme**，不是普通、带 30 天有效期的 URL Scheme/URL Link。上线前必须：

1. 使用国内非个人主体的小程序；官方 `generateNFCScheme` 目前仅向此类账号开放。
2. 在小程序后台完成「功能 → 硬件设备 → 设备管理」的设备接入。
3. 申请并通过「NFC 标签调起小程序」设备能力，取得 `model_id`。
4. 小程序至少有一个线上版本，且线上版本包含 `pages/publish/index` 页面。
5. 在服务端配置：

```dotenv
WX_APPID=你的小程序AppID
WX_APPSECRET=你的小程序AppSecret
WX_NFC_MODEL_ID=设备管理页分配的model_id
WX_NFC_ENV_VERSION=release
# 一型一码留空；只有设备能力明确要求“一机一码”时才填写：
WX_NFC_SN=
```

`AppSecret` 只能放服务端 `.env` 或云托管环境变量，绝不能写入小程序源码。修改后重启 API。

真机联调可临时将 `WX_NFC_ENV_VERSION` 设为 `trial`，但切换回 `release` 后应重新写标签。

### 没有 `model_id` 时也能用（降级方案）

缺少 AppID、AppSecret 或 `model_id` 时，系统**允许先保存物品资料，并且照常写卡读卡**：
`write-payload.scheme` 回落到自建链接 `https://nfc.guixun.local/t/<凭证>`。

这条链接**只作为凭证容器**，不承担跳转职责 —— 小程序读到它之后把整串发给服务端
`/api/nfc/resolve` 解析出凭证，再跳发布页。所以这个网址**不需要能打开**，也因此
不必为它开云托管的公网访问（那是个服务级开关，打开后整个 API 都公网可达）。

为什么用不产生费用的占位域名而不是真实云托管地址，是有意的：别人碰一下标签就能
在浏览器里看到凭证，占位地址既不暴露凭证也不产生费用。

官方能力只是**加分项**（让标签多一个「碰一下自动拉起小程序」），不是前置条件。
拿到 `model_id` 后配好环境变量，下一次写卡会自动改回官方 Scheme，**已写出去的
自建标签仍能读**（`resolve` 同时按 `launch_scheme` 精确匹配和从链接解析凭证两种方式查）。

`resolve` 的两种查法对应两类标签，缺一不可：自建链接按**解析出的凭证**查
（因为官方 Scheme 的 `?t=` 值由微信生成、不可自行拼），官方 Scheme 按
`launch_scheme` **精确匹配**。两种标签会混用（先降级写、后来申请到能力又写官方的），
只支持一种就会出现「不认识这张标签」。

官方文档：

- [NFC 标签打开小程序](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/NFC.html)
- [generateNFCScheme 服务端接口](https://developers.weixin.qq.com/miniprogram/dev/server/API/qrcode-link/url-scheme/api_generatenfcscheme.html)
- [wx.getNFCAdapter](https://developers.weixin.qq.com/miniprogram/dev/api/device/nfc/wx.getNFCAdapter.html)
- [Ndef.writeNdefMessage](https://developers.weixin.qq.com/miniprogram/dev/api/device/nfc/Ndef.writeNdefMessage.html)

## NDEF 标签格式

`apps/miniapp/miniprogram/utils/nfc.ts` 生成两条记录：

1. **URI Record**：`type = 0x55`，payload 首字节 URI code 为 `0x00`，后接完整的 `weixin://...` NFC Scheme。
2. **Android Application Record (AAR)**：`type = android.com:pkg`，payload 为 `com.tencent.mm`。

安卓需要 AAR 才会拉起微信；iOS 只读取 URI Record。`writeNdefMessage` 的 `records` 不暴露 TNF 参数，TNF 由微信根据记录类型生成，**AAR 的最终识别必须在真实安卓微信上验收**，单元测试只能验证记录字节和调用流程。

写入前会读取已有 URI：如果已绑定其他链接，将拒绝覆盖；同一 Scheme 可以重写。请使用可写 NDEF 标签，不要使用公交卡、门禁卡或只读标签。

### 写入失败怎么定位

微信的写入失败提示一律以 `writeNdefMessage:fail` 开头，**单看文案无法定位原因** —— 早期版本正是
因此把所有写入失败都显示成同一句“请保持标签贴近手机”。现在小程序会按 `errCode` 分别给出说明，
并把错误码与平台原始信息一起显示，同时提示本条数据需要多少字节：

| 错误码 | 含义 | 处理 |
|---|---|---|
| 13011 | 参数无效，内容被平台拒绝 | 小程序会自动改用微信生成的 URI 记录重试；仍失败请更新微信版本 |
| 13012 | NDEF 解析失败（内容被拒） | 同上 |
| 13017 | 系统内部错误 | 多为标签离开感应区，或**标签容量不足** |
| 13024 | 当前标签技术不支持该操作 | 更换 NDEF 标签 |
| 13001 | NFC 未开启 | 在系统设置中开启 NFC |
| 13016 / 13023 | 连接问题 | 保持贴卡，重新碰一碰 |

**容量是常见但容易被忽略的原因。** 写入内容 = 微信 NFC Scheme + AAR（32 字节）+ TLV 开销。
最常见的圆形贴纸是 NTAG213，**只有 137 字节可用**；小程序在写卡前会显示“本条数据约 N 字节”，
若超过 137 字节，就应换用 **NTAG215（504 字节）** 或 **NTAG216（888 字节）**。

另外，微信官方把 NFC 写卡的“适用卡范围”标为 **ISO 14443-4 标准的 CPU 卡**，
MIFARE Ultralight / NTAG（ISO 14443-3A，NFC Type 2）系列只在**部分安卓机型**支持写入。
若错误码是 13024 或 13017、且换成大容量标签仍然失败，请换另一台安卓手机交叉验证。

## 真机验收

1. 按根目录 README 启动数据库和 API，并用 `npm run miniapp:lan` 配置手机可访问的地址，或按云托管文档部署。
2. 微信开发者工具导入 `apps/miniapp`，使用真实 AppID，点击「真机调试」。
3. 在安卓/鸿蒙手机上开启 NFC，进入「NFC → 录入 NFC 物品」。
4. 填写资料，点击「保存并写入 NFC 标签」，把空白 NDEF 标签贴近手机背部直至成功。
5. 用另一部手机、另一微信账号碰标签：
   - 安卓微信 8.0.14 及以上可直接拉起；
   - iPhone 需 XS 或更新机型，解锁后还需点击一次系统通知横幅。
6. 填写拾获信息并发布。物主的 NFC 物品状态变为「有招领」，列表出现关联帖子。
7. 物主进入帖子，提交认领/联系申请；拾获者在「我的记录」中查看联系方式并完成线下核验。
8. 物主标记「已找回」后，标签解析返回 409，不再接受新的招领。
9. 解绑后旧标签返回 404；已存在的公开招领帖子保留，但不再关联物品。

微信开发者工具不能模拟 NFC 硬件。可点击物品卡片的「预览拾获页」检查页面和接口，但这不是 NFC 或 AAR 验收。iPhone 可系统碰一碰读取标签，**微信 `Ndef.writeNdefMessage` 不支持 iOS 写入**，录入请使用安卓/鸿蒙手机。

## 数据与权限边界

- `nfc_assets` 保存个人物品、随机凭证、Scheme、状态和写入状态；`items.nfc_asset_id` 保存招领帖子的关联。
- 标签只携带随机凭证对应的 Scheme，不写物主姓名、openid、手机号或住址。
- 公开解析接口不返回 `ownerUserId`、物主联系方式或管理字段；个人物品列表也不下发原始凭证和 Scheme。
- 管理接口要求当前用户就是物主；NFC 招领只能是 `found`，物主不能替自己的物品发布拾获信息。
- 同一拾获者对同一物品只能发布一条，数据库唯一索引防止并发重复。
- 招领帖子的物品名称、类别和物主公开特征由服务端按绑定资料生成，不能由客户端篡改关联含义。
- NFC 标签可被复制，不能作为物品归属证明。系统只整理线索，双方仍需线下核验。

## 主要接口

| 接口 | 用途 |
|---|---|
| `POST /api/nfc-assets` | 创建个人物品并取得标签写入内容 |
| `GET /api/me/nfc-assets` | 物主列表及关联招领 |
| `GET /api/me/nfc-assets/:id` | 读取自己的物品 |
| `PUT /api/me/nfc-assets/:id` | 编辑资料 |
| `POST /api/me/nfc-assets/:id/write-payload` | 取得/补生成 Scheme 与 AAR |
| `POST /api/me/nfc-assets/:id/confirm-write` | 真实写卡成功后确认状态 |
| `POST /api/me/nfc-assets/:id/status` | 标记使用中、丢失或找回 |
| `DELETE /api/me/nfc-assets/:id` | 解绑并撤销旧标签 |
| `GET /api/nfc/resolve` | 用 token 或 Scheme 解析公开物品资料 |
| `POST /api/items`（带 `nfcToken`） | 创建关联 NFC 物品的招领帖子 |

旧数据库启动时会自动补 `items.nfc_asset_id` 与防重复唯一索引，并创建 `nfc_assets` 表，无需手工执行 SQL。

## 检查

```powershell
npm run typecheck
npm run validate:miniapp
npm test
```

`apps/miniapp/test/nfc.test.ts` 覆盖 NDEF 字节、URI 解码、坏数据、覆盖保护、超时与重复回调；`apps/api/test/nfc.test.ts` 覆盖权限、写入状态、解析、关联招领、防重复、找回、解绑和微信 API 请求。硬件写入、系统拉起和 iOS 通知横幅不在自动化测试范围内。
