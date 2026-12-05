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
  options: { dark?: boolean } = {}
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

    markers.push({
      id: index,
      latitude: item.latitude as number,
      longitude: item.longitude as number,
      width: 26,
      height: 26,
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
