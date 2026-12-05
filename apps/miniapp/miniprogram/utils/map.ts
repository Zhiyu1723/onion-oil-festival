/**
 * 地图标记的构造与中心点决策。
 *
 * ## 为什么这部分单独抽出来
 *
 * `<map>` 组件的 `markers` 属性有几条硬性要求，写错不会报错、
 * 只是**标记不显示**：
 *
 *   - `id` 必须是**数字**（字符串会被忽略）；
 *   - `latitude` / `longitude` 必须是数字；
 *   - 缺字段的标记会被静默跳过。
 *
 * 而列表数据来自服务端，`latitude` 是可空的（老数据没有坐标）。
 * 所以「过滤出可用的、转成 map 需要的形状」这一步必须有地方集中处理，
 * 且值得单独测试。
 */
import type { CoordinateSource, ItemSummary } from "../types";
import {
  clusterIconPath,
  type ItemCluster
} from "./map-cluster";
import { isUsableCoordinate } from "./location";

/** 一个 `<map>` marker。字段名按小程序的要求。 */
export interface MapMarker {
  /** **必须是数字** —— 字符串 id 会让标记不显示。 */
  id: number;
  latitude: number;
  longitude: number;
  width: number;
  height: number;
  /**
   * 图钉图片。不传时 `<map>` 用微信默认的红色水滴 ——
   * 那既跟本项目的主色冲突，也无法区分坐标来源，所以总是显式给一个。
   */
  iconPath: string;
  /** 气泡，点标记时显示。 */
  callout: {
    content: string;
    color: string;
    fontSize: number;
    borderRadius: number;
    borderWidth: number;
    borderColor: string;
    bgColor: string;
    padding: number;
    display: "BYCLICK" | "ALWAYS";
    textAlign: "center" | "left" | "right";
  };
}

/** 校园默认中心（二校门），没有参照点时把地图落在这里。 */
export const CAMPUS_CENTER = {
  latitude: 40.0001,
  longitude: 116.3185
} as const;

/**
 * 默认缩放级别。
 *
 * 17 级大约能看到几百米范围，正好是「一个教学区」的尺度。
 * 太小（14）整个清华园挤在一屏，看不清具体位置；
 * 太大（19）又只能看到一栋楼。
 */
export const DEFAULT_MAP_SCALE = 17;

/**
 * 坐标来源对应的图钉。
 *
 * `user` 是实心（发布者亲手选的，准）；`dictionary` 带内芯
 * （从地名推算的估算值，误差可达百米）。
 *
 * 用**形状**区分而不是只用颜色：浅紫与深紫在小图钉上区分度很低，
 * 色觉障碍用户也分不出来。
 *
 * `active` 是选中态，用更深的紫。
 */
function pinFor(source: CoordinateSource, active: boolean): string {
  const known = source === "user";
  if (known) {
    return active
      ? "/assets/pin-user-active.png"
      : "/assets/pin-user.png";
  }
  return active
    ? "/assets/pin-estimate-active.png"
    : "/assets/pin-estimate.png";
}

/**
 * 把列表转成地图标记。
 *
 * 没有坐标的条目会被跳过 —— 这是**正常情况**（迁移前发布的老数据都没有
 * 坐标），不是错误，所以不抛异常、也不影响其余标记的显示。
 *
 * `id` 用数组下标而不是条目 id：`<map>` 要求数字 id，而条目 id 是 UUID。
 * 用下标就够了，因为标记只用于展示；点击时通过 `data-index` 回查条目。
 */
export function buildMarkers(
  items: ItemSummary[],
  options: { dark?: boolean; activeIndex?: number } = {}
): { markers: MapMarker[]; mappedItems: ItemSummary[] } {
  const markers: MapMarker[] = [];
  const mappedItems: ItemSummary[] = [];

  items.forEach((item) => {
    if (!isUsableCoordinate(item.latitude, item.longitude)) {
      return;
    }
    // mappedItems 与 markers 一一对应，所以下标是可靠的索引。
    const index = markers.length;
    mappedItems.push(item);

    const active = options.activeIndex === index;

    markers.push({
      id: index,
      latitude: item.latitude as number,
      longitude: item.longitude as number,
      /*
       * 图钉给得比默认大一点：默认 24 太小，估算/实心的形状差异
       * 在那个尺寸下看不出来，等于白做区分。
       *
       * 注意这是 CSS 像素，不是 rpx —— `<map>` 的 marker 尺寸用的是 px。
       */
      width: active ? 34 : 28,
      height: active ? 42 : 35,
      iconPath: pinFor(item.coordinateSource, active),
      callout: {
        // 标题可能很长，这里直接截断；气泡本身不支持多行省略。
        content: item.title.length > 12
          ? `${item.title.slice(0, 12)}…`
          : item.title,
        color: options.dark ? "#1b0f22" : "#24172f",
        fontSize: 12,
        borderRadius: 8,
        borderWidth: 0,
        borderColor: "transparent",
        bgColor: options.dark ? "#e8d9f2" : "#ffffff",
        padding: 8,
        // BYCLICK 而不是 ALWAYS：同时显示十几个气泡会互相遮挡，
        // 反而看不清有哪些点。
        display: "BYCLICK",
        textAlign: "center"
      }
    });
  });

  return { markers, mappedItems };
}

/**
 * marker id 的分区。
 *
 * 单个条目与聚合簇共用一份 `markers` 数组（`<map>` 只接受一个数组），
 * 所以必须能从 `markerId` 反推出「点的是单个条目还是聚合簇」。
 *
 * 用**编号区间**而不是「加字段」：`<map>` 的 marker 对象只认它认识的字段，
 * 自定义字段不会回传（`bindmarkertap` 只给 `markerId`）。
 *
 * 单个条目从 `SINGLE_MARKER_BASE` 开始编号 —— 这个偏移量远大于任何
 * 现实的聚合簇数量，所以两类 id 不可能撞上。用区间而不是奇偶之类的
 * 编码，是因为一眼就能看出「这个 id 属于哪一类」，排查时不用心算。
 */
export const SINGLE_MARKER_BASE = 1000;

/** 聚合簇 marker 的 id：直接用簇下标。 */
export function groupMarkerId(clusterIndex: number): number {
  return clusterIndex;
}

/** 单个条目 marker 的 id。 */
export function singleMarkerId(index: number): number {
  return SINGLE_MARKER_BASE + index;
}

/**
 * 从 `bindmarkertap` 拿到的 `markerId` 解出它指的是哪一类、哪一个。
 *
 * 两类都校验**有效范围**，越界一律返回 `null`。
 *
 * 为什么不能只判区间起点：`<map>` 在极端情况下可能回传我们没编过的值
 * （比如 marker 刚被替换掉、但点击事件还带着旧 id）。这时夹到 0 或
 * 当成第一个，就会「点了空白处却弹出第一条的详情」—— 比什么都不做
 * 更让人困惑。所以宁可返回 `null`，让调用方直接忽略。
 */
export function decodeMarkerId(
  markerId: number,
  groupCount: number,
  singleCount: number
): { kind: "group"; index: number } | { kind: "single"; index: number } | null {
  // 只接受整数：`<map>` 传回来的是我们编的数字 id，出现小数说明
  // 这个值不是我们给的，按越界处理。
  if (!Number.isInteger(markerId)) {
    return null;
  }
  if (markerId >= SINGLE_MARKER_BASE) {
    const index = markerId - SINGLE_MARKER_BASE;
    return index < singleCount ? { kind: "single", index } : null;
  }
  if (markerId >= 0 && markerId < groupCount) {
    return { kind: "group", index: markerId };
  }
  return null;
}

/**
 * 聚合簇的图钉。
 *
 * ## 为什么簇不区分坐标来源
 *
 * 单个条目的图钉用实心/带芯区分「发布者选点」和「地名估算」。
 * 聚合簇**刻意不区分**：一个簇里往往两种来源都有，
 * 无论画成实心还是带芯都是在替一部分成员说谎。
 * 数量比来源更重要 —— 来源可以在展开后的列表里逐条看。
 *
 * `label` 把数量写在图钉旁边。图标本身也已经印了数字
 * （见 `gen-map-pins.py`），这里是第二重保证：万一某个机型上
 * 图标渲染异常，数字仍然读得到。
 */
export function buildGroupMarkers(
  groups: ItemCluster[]
): MapMarker[] {
  return groups.map((cluster, index) => ({
    id: groupMarkerId(index),
    latitude: cluster.latitude,
    longitude: cluster.longitude,
    // 聚合图钉比单个图钉大一圈：上面要写字，太小的数字看不清。
    width: 34,
    height: 34,
    iconPath: clusterIconPath(cluster.items.length),
    callout: {
      content: `${cluster.items.length} 条 · 点开看`,
      color: "#24172f",
      fontSize: 12,
      borderRadius: 8,
      borderWidth: 0,
      borderColor: "transparent",
      bgColor: "#ffffff",
      padding: 8,
      display: "BYCLICK",
      textAlign: "center"
    }
  }));
}

/**
 * 单个条目的图钉（复用 `buildMarkers` 的样式规则，但 id 走单条区间）。
 *
 * 不复用 `buildMarkers` 直接产出：那个函数按下标编号，会与聚合簇的
 * id 撞上。这里保留同样的视觉规则（尺寸、来源图钉、气泡），只换编号。
 */
export function buildSingleMarkers(
  items: ItemSummary[],
  options: { activeIndex?: number } = {}
): { markers: MapMarker[]; mappedItems: ItemSummary[] } {
  const { markers, mappedItems } = buildMarkers(items, options);
  return {
    markers: markers.map((marker, index) => ({
      ...marker,
      id: singleMarkerId(index)
    })),
    mappedItems
  };
}

/**
 * 决定地图初始中心。
 *
 * 优先级：
 *   1. 用户自己选的参照点（`origin`）—— 最贴近「我在这附近」；
 *   2. 列表里第一个有坐标的条目 —— 至少能看见东西，而不是一片空白；
 *   3. 校园中心 —— 兜底。
 *
 * 第 2 条不能省：如果用户没有定位（比如拒绝了授权、或类目未开通
 * `getLocation`），用校园中心当起点会让用户看到一张空地图，
 * 而他其实只是没开定位 —— 看起来像「这个功能坏了」。
 */
export function decideMapCenter(
  origin: { latitude: number; longitude: number } | null,
  items: ItemSummary[]
): { latitude: number; longitude: number } {
  if (origin && isUsableCoordinate(origin.latitude, origin.longitude)) {
    return origin;
  }

  const first = items.find((item) =>
    isUsableCoordinate(item.latitude, item.longitude)
  );
  if (first) {
    return {
      latitude: first.latitude as number,
      longitude: first.longitude as number
    };
  }

  return { ...CAMPUS_CENTER };
}

/**
 * 当前地图数据是基于什么中心算的，用于给用户一句解释。
 *
 * 用 `source` 而不是直接判断 label 是否为空：字典估算是根据地名查出来的，
 * 误差可达百米，界面文案必须与真实定位区分开。
 */
export function describeMapScope(
  source: CoordinateSource,
  label: string
): string {
  if (source === "user") {
    return "以你的位置为中心";
  }
  if (source === "dictionary" && label) {
    return `以「${label}」为中心`;
  }
  return "清华园全图";
}

/**
 * 详情页地图的说明文字。
 *
 * ## 为什么必须按来源分情况
 *
 * 服务端会在发布时拿地点文字去校园字典里查坐标，所以**大量条目
 * 的坐标是估算出来的**，并不是发布者亲手点的。
 *
 * 之前这里写死一句「发布者在地图上标出的位置」，对估算坐标也一样说 ——
 * 那是替发布者断言了一件我们并不知道的事。用户按这个点去找东西，
 * 可能被指到几百米外。
 *
 * 返回 `note`（标题右侧的短说明）与 `hint`（地图下方的补充提示）两段。
 * 两段由同一个函数产出，而不是在页面里各写一份 —— 分开写容易出现
 * 「标题说用户选点、提示却说仅供参考」这种自相矛盾的组合。
 */
export function mapNoteFor(
  source: CoordinateSource,
  fallbackLabel: string
): { note: string; hint: string } {
  if (source === "user") {
    return {
      note: "发布者在地图上标出的位置",
      hint: "由发布者标记，仅供参考；物品实际位置可能与此有出入。"
    };
  }

  if (source === "dictionary") {
    const from = fallbackLabel.trim();
    return {
      note: from ? `根据地名「${from}」估算的位置` : "根据地名估算的位置",
      /*
       * 估算坐标误差可达百米，必须把这句写出来。
       * 只说「根据地名估算」用户不一定意识到偏差有多大，
       * 而他们很可能直接照着点去找东西。
       */
      hint: "这个位置由地名推算得出，可能有百米左右的偏差，请以实际地点为准。"
    };
  }

  // unknown / none：来源不明，不知道就说不知道。
  return {
    note: "位置仅供参考",
    hint: "这条信息的位置来源不明确，建议先与发布者确认。"
  };
}
