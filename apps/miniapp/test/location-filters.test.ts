import assert from "node:assert/strict";
import test from "node:test";

import {
  locationCoordinate,
  locationKeyword,
  locationLandmark,
  locationOff,
  splitTransition,
  type LocationFilterFields,
  type LocationTransition
} from "../miniprogram/utils/location-filters.js";

/** 一个「四处都脏」的起始状态，用来验证转换是否真的把该清的清干净了。 */
const DIRTY: LocationFilterFields = {
  location: "六教",
  lat: "40.0034",
  lng: "116.3288",
  near: "图书馆"
};

/**
 * 每种模式**允许**非空的字段集合。
 *
 * 这是本文件的中心断言：不属于该模式的字段必须为空。
 * 只要有人再手工拼 setData 并漏掉一个字段，这里的矩阵就会失败。
 */
const ALLOWED: Record<string, Array<keyof LocationFilterFields>> = {
  off: ["location"],
  keyword: ["location"],
  coordinate: ["lat", "lng"],
  landmark: ["near"]
};

const ALL_FIELDS: Array<keyof LocationFilterFields> = [
  "location",
  "lat",
  "lng",
  "near"
];

/** 断言转换结果与该模式的「允许字段集合」一致。 */
function assertModeShape(transition: LocationTransition) {
  const allowed = ALLOWED[transition.mode];
  assert.ok(allowed, `未知模式：${transition.mode}`);

  for (const field of ALL_FIELDS) {
    const value = transition.filters[field];
    if (allowed.includes(field)) {
      continue;
    }
    assert.equal(
      value,
      "",
      `模式 ${transition.mode} 下 ${field} 应为空，实际是 ${JSON.stringify(value)}`
    );
  }
}

test("off：清掉所有位置字段，但保留手打的搜索词", () => {
  const transition = locationOff(DIRTY);
  assert.equal(transition.mode, "off");
  // 关掉「附近」不等于清空搜索框 —— 那会让用户以为自己输入的字被吃掉了。
  assert.equal(transition.filters.location, "六教");
  assert.equal(transition.filters.lat, "");
  assert.equal(transition.filters.lng, "");
  assert.equal(transition.filters.near, "");
  assert.equal(transition.nearby, false);
  assert.equal(transition.nearSource, "none");
  assertModeShape(transition);
});

test("keyword：只留 location，位置字段全清", () => {
  const transition = locationKeyword("图书馆");
  assert.equal(transition.mode, "keyword");
  assert.equal(transition.filters.location, "图书馆");
  assert.equal(transition.nearby, false);
  // 关键：手打地名必须退出附近模式，否则服务端的 LIKE 过滤会先砍掉一批，
  // 「图书馆附近的六教线索」这类跨地点的附近结果永远搜不出来。
  assert.equal(transition.filters.near, "");
  assert.equal(transition.nearSource, "none");
  assertModeShape(transition);
});

test("coordinate：只给经纬度，且是唯一产生 user 来源的地方", () => {
  const transition = locationCoordinate({
    latitude: 40.0034,
    longitude: 116.3288
  });
  assert.equal(transition.mode, "coordinate");
  assert.equal(transition.filters.lat, "40.0034");
  assert.equal(transition.filters.lng, "116.3288");
  assert.equal(transition.filters.location, "");
  assert.equal(transition.filters.near, "");
  assert.equal(transition.nearby, true);
  // 只有真机定位才配显示地图蓝点。
  assert.equal(transition.nearSource, "user");
  assertModeShape(transition);
});

test("coordinate：数字被转成字符串（要拼进查询串）", () => {
  const transition = locationCoordinate({
    latitude: 40,
    longitude: 116.3
  });
  assert.equal(transition.filters.lat, "40");
  assert.equal(transition.filters.lng, "116.3");
  assert.equal(
    typeof transition.filters.lat,
    "string",
    "查询串参数必须是字符串，否则 api 层会拼出 [object Object]"
  );
});

test("landmark：只给 near，清掉坐标（否则服务端会忽略这个中心）", () => {
  const transition = locationLandmark("六教");
  assert.equal(transition.mode, "landmark");
  assert.equal(transition.filters.near, "六教");
  assert.equal(transition.nearLabel, "六教");
  assert.equal(transition.nearby, true);
  // 坐标与地名互斥：同时给时服务端优先用坐标，用户选的「中心」被静默忽略。
  assert.equal(transition.filters.lat, "");
  assert.equal(transition.filters.lng, "");
  // 同理清掉 location，否则 LIKE 过滤会砍掉跨地点的附近结果。
  assert.equal(transition.filters.location, "");
  assertModeShape(transition);
});

test("landmark：来源是 dictionary 而不是 user（字典坐标是估算的）", () => {
  const transition = locationLandmark("图书馆");
  assert.equal(
    transition.nearSource,
    "dictionary",
    "字典坐标误差可达百米，不能对这种情况说「就在你附近」"
  );
  // 它同时是地图蓝点的开关，只有 user 才该显示蓝点。
  assert.notEqual(transition.nearSource, "user");
});

test("从任何脏状态切到任何模式，结果都只由目标模式决定", () => {
  const targets: LocationTransition[] = [
    locationOff(DIRTY),
    locationKeyword("西区食堂"),
    locationCoordinate({ latitude: 1, longitude: 2 }),
    locationLandmark("二校门")
  ];

  for (const transition of targets) {
    assertModeShape(transition);
  }
});

test("每个转换都显式给出 nearSource，不留 undefined", () => {
  // 这是之前那个 bug 的本质：漏清 nearSource 时它是 undefined/陈旧值，
  // 而它是地图 show-location 的开关 —— 请求失败时没人会来纠正它，
  // 地图就会挂着上一轮真机定位的蓝点。
  const targets = [
    locationOff(DIRTY),
    locationKeyword("六教"),
    locationCoordinate({ latitude: 40, longitude: 116 }),
    locationLandmark("六教")
  ];
  for (const transition of targets) {
    assert.ok(
      transition.nearSource === "none" ||
        transition.nearSource === "user" ||
        transition.nearSource === "dictionary",
      `nearSource 必须是三个合法值之一，实际是 ${String(transition.nearSource)}`
    );
  }
});

test("splitTransition：拆出的字段名与 filters 的真实键一致", () => {
  const transition = locationCoordinate({ latitude: 40.0034, longitude: 116.3288 });
  const { state, filterPatch } = splitTransition(transition);

  // 小程序的 setData 用路径写法时必须精确匹配键名，
  // 写错（比如 "filters.latitude"）不会报错，只是静默不生效。
  assert.deepEqual(Object.keys(filterPatch).sort(), [
    "filters.lat",
    "filters.lng",
    "filters.location",
    "filters.near"
  ]);
  assert.equal(filterPatch["filters.lat"], "40.0034");
  assert.equal(filterPatch["filters.lng"], "116.3288");
  assert.equal(filterPatch["filters.location"], "");
  assert.equal(filterPatch["filters.near"], "");

  assert.deepEqual(Object.keys(state).sort(), [
    "nearHint",
    "nearLabel",
    "nearSource",
    "nearby"
  ]);
  assert.equal(state.nearSource, "user");
  assert.equal(state.nearby, true);
});

test("splitTransition：off 保留 location 到路径写法里", () => {
  const { state, filterPatch } = splitTransition(locationOff(DIRTY));
  assert.equal(filterPatch["filters.location"], "六教");
  assert.equal(state.nearby, false);
  assert.equal(state.nearHint, "");
  assert.equal(state.nearLabel, "");
  assert.equal(state.nearSource, "none");
});

test("nearHint 一律为空，交给服务端响应填（避免显示未经确认的范围）", () => {
  // 范围文案（「约 1000 米内」）来自服务端返回的半径。
  // 本地猜一个数字会出现「界面写 1 公里、服务端实际用了别的半径」的不一致。
  const targets = [
    locationOff(DIRTY),
    locationKeyword("六教"),
    locationCoordinate({ latitude: 40, longitude: 116 }),
    locationLandmark("六教")
  ];
  for (const transition of targets) {
    assert.equal(
      transition.nearHint,
      "",
      `${transition.mode} 不应在本地编造范围文案`
    );
  }
});

test("转换是纯函数：不修改传入的 filters", () => {
  const input: LocationFilterFields = { ...DIRTY };
  const snapshot = { ...input };
  locationOff(input);
  locationCoordinate({ latitude: 1, longitude: 2 });
  locationLandmark("六教");
  locationKeyword("六教");
  assert.deepEqual(input, snapshot, "传入的 filters 被改动了");
});
