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
