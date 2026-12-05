/**
 * 「位置筛选模式」的状态转换。
 *
 * ## 为什么要把这件事抽出来
 *
 * 首页有三种互斥的位置筛选，各自对应 `filters` 里的一组字段：
 *
 * | 模式        | 谁触发                | 用到的字段                    |
 * |-------------|----------------------|------------------------------|
 * | `keyword`   | 手打地名             | `location`（服务端 LIKE 过滤）|
 * | `coordinate`| 「用我的位置」        | `lat` / `lng`                 |
 * | `landmark`  | 点「XX 附近」chip     | `near`                        |
 * | `off`       | 关掉开关 / 重置       | 全空                          |
 *
 * 这四种模式必须**整体切换**：字段之间有两组互斥关系（见下），
 * 只要漏清一个字段，就会进入一个界面显示与实际请求不一致的状态。
 *
 * 之前的写法是直接在页面里散着 `setData({...})`，于是同一个疏漏
 * 犯了两次：关掉「附近」时忘了清 `nearSource`。它虽然在请求成功后
 * 会被服务端响应覆盖，但**请求失败时不会** —— 地图会留着上一轮的
 * 真机定位蓝点，指示一个与当前列表毫无关系的旧坐标。
 *
 * 散着写的问题不是「写错了」，而是**错了看不出来，也没法测**。
 * 把转换收成纯函数之后：
 *   1. 一个模式只有一个出口，不可能只清一半；
 *   2. 可以用测试逐个断言「切到任何模式后，不属于该模式的字段一定是空的」。
 *
 * ## 两组互斥关系的由来
 *
 * - **坐标 与 地名互斥**：同时给时服务端优先用坐标，
 *   用户选的「中心」会被静默忽略。
 * - **`near` 与 `location` 互斥**：`location` 走服务端 `LIKE` 过滤，
 *   会先按名字砍掉一批，于是「图书馆附近的六教线索」这类跨地点的
 *   附近结果永远搜不出来 —— 而用户以为自己看的是「图书馆附近有什么」。
 */

import type { CoordinateSource } from "../types";

/** 与位置筛选相关的 `filters` 字段。 */
export interface LocationFilterFields {
  /** 按名字精确过滤（服务端 `LIKE`）。 */
  location: string;
  /** 真实定位得到的纬度（字符串，直接拼进查询串）。 */
  lat: string;
  /** 真实定位得到的经度。 */
  lng: string;
  /** 以某个校园地名为中心做距离排序。 */
  near: string;
}

/** 位置筛选模式。 */
export type LocationMode = "off" | "keyword" | "coordinate" | "landmark";

/** 一次位置状态转换的结果。 */
export interface LocationTransition {
  /** 模式名，用于断言与示意。 */
  mode: LocationMode;
  /** 需要写回 `filters` 的字段（总是给出**全部四个**，不留半清的可能）。 */
  filters: LocationFilterFields;
  /** 是否处于「附近」状态（决定开关与 chip 的选中态）。 */
  nearby: boolean;
  /** 给用户看的一句范围说明；空串表示不显示。 */
  nearHint: string;
  /** 地名模式的中心名；非地名模式一律空串。 */
  nearLabel: string;
  /**
   * 地图蓝点与范围文案的依据。
   *
   * 刻意**不**保留上一轮的值：请求失败时不会有人来纠正它。
   */
  nearSource: CoordinateSource;
}

const EMPTY_FILTERS: LocationFilterFields = {
  location: "",
  lat: "",
  lng: "",
  near: ""
};

/** 关闭位置筛选：所有位置字段与状态一起清空。 */
export function locationOff(
  filters: LocationFilterFields
): LocationTransition {
  return {
    mode: "off",
    // 保留用户手打的 `location`：关掉「附近」不等于清空搜索框，
    // 那会让用户以为自己输入的字被吃掉了。
    filters: { ...EMPTY_FILTERS, location: filters.location },
    nearby: false,
    nearHint: "",
    nearLabel: "",
    nearSource: "none"
  };
}

/** 手打地名：清掉一切位置相关的字段，只留 `location`。 */
export function locationKeyword(text: string): LocationTransition {
  return {
    mode: "keyword",
    filters: { ...EMPTY_FILTERS, location: text },
    nearby: false,
    nearHint: "",
    nearLabel: "",
    nearSource: "none"
  };
}

/**
 * 用真实定位：只给坐标。
 *
 * `nearSource: "user"` 是这里**唯一**会产生 `user` 的地方 ——
 * 它同时是地图 `show-location` 的开关，只有真机定位才配显示蓝点。
 */
export function locationCoordinate(
  location: { latitude: number | string; longitude: number | string }
): LocationTransition {
  return {
    mode: "coordinate",
    filters: {
      ...EMPTY_FILTERS,
      lat: String(location.latitude),
      lng: String(location.longitude)
    },
    nearby: true,
    nearHint: "",
    nearLabel: "",
    nearSource: "user"
  };
}

/**
 * 以校园地名为中心：只给 `near`，清掉坐标与 `location`。
 *
 * `nearSource` 用 `dictionary` 而不是 `user`：字典坐标是估算的，
 * 误差可达百米，界面不能对这种情况说「就在你附近」。
 */
export function locationLandmark(landmark: string): LocationTransition {
  return {
    mode: "landmark",
    filters: { ...EMPTY_FILTERS, near: landmark },
    nearby: true,
    nearHint: "",
    nearLabel: landmark,
    nearSource: "dictionary"
  };
}

/**
 * 把转换结果拆成两次 `setData` 的载荷。
 *
 * 页面必须分两步写：先改 `filters` 之外的展示状态，再改 `filters`。
 * 这不是洁癖 —— 小程序的 `setData` 对 `filters` 这种嵌套对象，
 * 用 `"filters.lat"` 这样的路径写法与整体替换混用容易踩坑
 * （之前 `resetFilters` 整体替换、其余地方用路径写法）。
 * 统一由这里产出，页面不再自己拼字段名。
 */
export function splitTransition(transition: LocationTransition): {
  state: Partial<{
    nearby: boolean;
    nearHint: string;
    nearLabel: string;
    nearSource: CoordinateSource;
  }>;
  filterPatch: Record<string, string>;
} {
  return {
    state: {
      nearby: transition.nearby,
      nearHint: transition.nearHint,
      nearLabel: transition.nearLabel,
      nearSource: transition.nearSource
    },
    filterPatch: {
      "filters.location": transition.filters.location,
      "filters.lat": transition.filters.lat,
      "filters.lng": transition.filters.lng,
      "filters.near": transition.filters.near
    }
  };
}
