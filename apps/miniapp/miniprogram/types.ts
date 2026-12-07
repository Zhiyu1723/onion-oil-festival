export type ItemType = "lost" | "found";
export type ItemStatus = "open" | "contacted" | "closed";
export type ClaimStatus = "pending" | "contacted";
export type NfcAssetStatus = "active" | "lost" | "found" | "returned";
export type NfcWriteState = "pending" | "written";
/**
 * 列表的排序方式。
 *
 * `nearby` 是「只给了地点、没给关键词」时的模式：按距离升序。
 * 它与 `recent` 的区别必须让界面能感知到 —— 否则用户看到顺序变了
 * 却不知道为什么。
 */
export type MatchMode = "recent" | "fuzzy" | "nearby" | "ai";

/**
 * 坐标的来源。
 *
 * - `user`：用户在地图上亲自选的点或真实定位，准确；
 * - `dictionary`：根据用户填的地名从校园地点字典里查出来的估算值，
 *   误差可达百米 —— 界面**不能**对这种情况说「就在你附近」；
 * - `unknown`：有坐标但来源不明（迁移前的老数据）。界面必须按
 *   「不敢断言」来措辞 —— 不知道就说不知道，比猜一个更确定的答案安全；
 * - `none`：没有位置信息。
 */
export type CoordinateSource = "user" | "dictionary" | "unknown" | "none";

export interface AiMatchMetadata {
  configured: boolean;
  requested: boolean;
  used: boolean;
  model: string | null;
  message: string | null;
}

export interface ItemSummary {
  id: string;
  type: ItemType;
  title: string;
  category: string;
  location: string;
  occurredAt: string;
  description: string;
  status: ItemStatus;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  coverImage: string | null;
  claimCount: number;
  isOwner: boolean;
  /** 可选坐标（gcj02）。老数据为 null。 */
  latitude: number | null;
  longitude: number | null;
  /**
   * 坐标来源。界面据此决定措辞：
   * 只有 `user` 才敢说「就在这里」，`dictionary` 只能说「大致在这一带」。
   */
  coordinateSource: CoordinateSource;
  relevanceScore?: number;
  matchReason?: string;
  /** 仅「附近」模式下由服务端返回，单位米。 */
  distanceMeters?: number;
}

export interface ItemDetail extends ItemSummary {
  images: string[];
  /** 仅当请求者是发布者时返回，用于编辑页回填联系方式。 */
  ownerContact: string | null;
}

export interface Claim {
  id: string;
  description: string;
  contact: string;
  status: ClaimStatus;
  createdAt: string;
  updatedAt: string;
}

export interface OwnerItem extends ItemSummary {
  claims: Claim[];
}

export interface MyClaim {
  id: string;
  itemId: string;
  description: string;
  status: ClaimStatus;
  createdAt: string;
  itemType: ItemType;
  itemTitle: string;
  itemLocation: string;
  itemStatus: ItemStatus;
}

export interface ItemFilters {
  q: string;
  type: "" | ItemType;
  category: string;
  location: string;
  from: string;
  to: string;
  /**
   * 参照点坐标（字符串形式，直接拼进查询串）。
   *
   * 为什么用字符串而不是 number：这些值最终要进 URL 查询串，
   * 而 `ItemFilters` 的其它字段全都是可空的字符串。
   * 保持同一种类型可以让序列化逻辑保持简单（见 `listItems`）。
   */
  lat: string;
  lng: string;
  /** 地名文本，服务端做模糊匹配。与 lat/lng 同时给时，坐标优先。 */
  near: string;
}

export interface CreateItemInput {
  type: ItemType;
  title: string;
  category: string;
  location: string;
  occurredAt: string;
  description: string;
  contactOwner: string;
  imageUrls: string[];
  /**
   * 可选坐标（gcj02），来自 `wx.chooseLocation`。
   *
   * 必须是 `null` 而不是缺省：服务端把「只给一个坐标」判为错误，
   * 显式传 null 才是「我没标位置」。
   */
  latitude: number | null;
  longitude: number | null;
  /** 仅 NFC 碰一碰发布招领时携带，普通发布省略。 */
  nfcToken?: string;
}

export interface NfcFoundItem {
  id: string;
  title: string;
  location: string;
  status: ItemStatus;
  createdAt: string;
}

export interface NfcAsset {
  id: string;
  name: string;
  category: string;
  description: string;
  imageUrl: string | null;
  status: NfcAssetStatus;
  writeState: NfcWriteState;
  hasLaunchScheme: boolean;
  createdAt: string;
  updatedAt: string;
  lastWrittenAt: string | null;
}

export interface NfcAssetWithFound extends NfcAsset {
  foundItems: NfcFoundItem[];
}

export interface NfcConfiguration {
  configured: boolean;
  message: string;
}

export interface NfcWritePayload {
  token: string;
  /**
   * 要写进 NFC 标签的凭证 —— **只有这一串（`gxf_` + 43 位）**，没有任何物品信息。
   *
   * 标签不存物品名/类别，所以物主改了这些字段**不需要重写标签**；读取时用凭证
   * 去服务端查最新信息。凭证本身 47 字节，但写完的整条报文约 100 字节 ——
   * 因为微信自带的 URI 写入只接受合法网址，`writeNfcTag` 会把它包成
   * `https://gxf.invalid/t/<凭证>`（见 `utils/nfc.ts` 的 `tagTokenToUri`）。
   */
  text: string;
  /**
   * 微信官方 Scheme，未配置官方 NFC 能力时为 `null`。
   *
   * 它**只决定「碰一下能不能自动拉起小程序」**，不影响写卡与读卡：
   * 写卡用的是上面的 `text`。
   */
  scheme: string | null;
  aarPackage: "com.tencent.mm";
  configuration?: NfcConfiguration;
}

export interface NfcAssetInput {
  name: string;
  category: string;
  description: string;
  imageUrl: string | null;
}

/** 「附近」筛选的元信息，用于告诉用户当前是基于什么在排序。 */
export interface NearMetadata {
  source: CoordinateSource;
  label: string | null;
  radiusMeters: number;
}

export interface ItemSearchResponse {
  items: ItemSummary[];
  total: number;
  matchMode: MatchMode;
  /** 未启用附近筛选时为 null。 */
  near: NearMetadata | null;
  ai: AiMatchMetadata;
}

export interface ItemMatchesResponse {
  items: ItemSummary[];
  total: number;
  matchMode: Exclude<MatchMode, "recent">;
  ai: AiMatchMetadata;
}

/** `POST /api/auth/login` 的响应。 */
export interface AuthLoginResponse {
  token: string;
  userId: string;
  expiresAt: string;
  /** `wechat` 表示真实 openid 登录，`development` 表示服务端未配置密钥时的本地会话。 */
  mode: "wechat" | "development";
}

/** `GET /api/auth/status` 的响应。 */
export interface AuthStatusResponse {
  wechatLogin: boolean;
  appIdSuffix: string | null;
  mode: "wechat" | "development";
  message: string;
}
