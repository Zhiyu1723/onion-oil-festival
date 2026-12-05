/**
 * 地图页逻辑的测试：缩放级别推算、筛选、以及坐标来源的统计。
 *
 * ## 为什么这些值得测
 *
 * 这三块逻辑的共同问题是**错了也不报错**，只是结果看起来不对：
 *
 *   - 缩放级别算错 → 标记全在屏幕外，地图看起来是空的，
 *     跟「这些条目本来就没位置」完全无法区分；
 *   - 筛选口径不统一 → 「另有 N 条未标位置」里的 N 和标记数量对不上，
 *     用户会以为漏了几条；
 *   - 来源统计错 → 图例上写「0 个估算点」，实际地图上大半是估算点。
 *
 * 所以这里把口径钉死，尤其是「视野必须装得下所有坐标」这条。
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { ItemSummary } from "../miniprogram/types.js";
import {
  clampScale,
  countBySource,
  fitMapScale,
  MAX_MAP_SCALE,
  MIN_MAP_SCALE,
  selectMapItems,
  sourceLegend
} from "../miniprogram/utils/map-page.js";

/** 与页面一致的地图可视区。 */
const VIEWPORT = { width: 375, height: 420 };

/** `scale` 与「每像素米数」的换算，与实现同一个口径。 */
function metersPerPixel(scale: number): number {
  return Math.pow(2, 16 - scale);
}

/**
 * 在给定缩放级别下，一屏能覆盖多少米。
 *
 * 注意视口宽高要乘上米/像素；下面的断言用这个反推「装不装得下」。
 */
function coverage(scale: number): { width: number; height: number } {
  const mpp = metersPerPixel(scale);
  return { width: VIEWPORT.width * mpp, height: VIEWPORT.height * mpp };
}

/**
 * 校园地标的真实坐标跨度，取自 `apps/api/src/landmarks.ts` 里
 * 最东/最西/最北/最南的几个点。
 */
const CAMPUS_EXTREMES = [
  { latitude: 40.0001, longitude: 116.3185 }, // 二校门
  { latitude: 40.0075, longitude: 116.3215 }, // 紫荆公寓（最北）
  { latitude: 40.0045, longitude: 116.3288 }, // 六教（最东）
  { latitude: 40.0028, longitude: 116.3145 }  // 近春园（最西）
];

function item(overrides: Partial<ItemSummary> = {}): ItemSummary {
  return {
    id: "item-1",
    type: "found",
    title: "捡到一张校园卡",
    category: "证件卡包",
    location: "六教",
    occurredAt: "2026-12-01T10:00:00.000Z",
    description: "在教室捡到的",
    status: "open",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    closedAt: null,
    coverImage: null,
    claimCount: 0,
    isOwner: false,
    latitude: 40.0034,
    longitude: 116.3288,
    coordinateSource: "user",
    ...overrides
  };
}

// ---------------------------------------------------------------- 缩放级别

test("校园尺度的坐标跨度能装进算出来的视野（这是地图不空的前提）", () => {
  const scale = fitMapScale(CAMPUS_EXTREMES, VIEWPORT, 17);
  const span = coverage(scale);

  // 按实现里的换算把经纬度跨度折成米，再跟视野比。
  const latSpan =
    (Math.max(...CAMPUS_EXTREMES.map((p) => p.latitude)) -
      Math.min(...CAMPUS_EXTREMES.map((p) => p.latitude))) *
    111_320;
  const lonSpan =
    (Math.max(...CAMPUS_EXTREMES.map((p) => p.longitude)) -
      Math.min(...CAMPUS_EXTREMES.map((p) => p.longitude))) *
    111_320 *
    Math.cos((40 * Math.PI) / 180);

  assert.ok(
    span.height >= latSpan,
    `南北向装不下：视野 ${span.height.toFixed(0)}m < 跨度 ${latSpan.toFixed(0)}m`
  );
  assert.ok(
    span.width >= lonSpan,
    `东西向装不下：视野 ${span.width.toFixed(0)}m < 跨度 ${lonSpan.toFixed(0)}m`
  );

  // 顺便钉住「校园全图大约是 14 级」。这个数字直接决定初始观感，
  // 变化时应当是有意的。
  assert.ok(
    scale <= 15 && scale >= MIN_MAP_SCALE,
    `校园全图的级别应落在 3~15，实际 ${scale}`
  );
});

test("固定用 17 级装不下校园跨度（记录第一版为什么是空的）", () => {
  // 这是回归测试：第一版写死 DEFAULT_MAP_SCALE(17)，
  // 一屏只看得到 200m 左右，而校园跨度近 1200m，大部分标记跑到画面外。
  const span = coverage(17);
  const lonSpan =
    (Math.max(...CAMPUS_EXTREMES.map((p) => p.longitude)) -
      Math.min(...CAMPUS_EXTREMES.map((p) => p.longitude))) *
    111_320 *
    Math.cos((40 * Math.PI) / 180);

  assert.ok(
    span.width < lonSpan,
    `如果 17 级已经装得下，这个修复就没有必要了（视野 ${span.width.toFixed(0)}m）`
  );
});

test("坐标范围越大，缩放级别越小（看到的范围更大）", () => {
  const near = fitMapScale(
    [
      { latitude: 40.003, longitude: 116.328 },
      { latitude: 40.0035, longitude: 116.329 }
    ],
    VIEWPORT,
    17
  );
  const far = fitMapScale(CAMPUS_EXTREMES, VIEWPORT, 17);
  assert.ok(near > far, `小范围应更放大：${near} 应当大于 ${far}`);
});

test("没有坐标时用回退级别", () => {
  assert.equal(fitMapScale([], VIEWPORT, 17), 17);
});

test("只有一个坐标时用回退级别（否则会怼到那一栋楼上）", () => {
  const scale = fitMapScale(
    [{ latitude: 40.0034, longitude: 116.3288 }],
    VIEWPORT,
    14
  );
  assert.equal(scale, 14);
});

test("无效坐标（0,0 和 null）被忽略", () => {
  // (0,0) 是「几内亚湾」，迁移前的脏数据里出现过，不能当成有效位置。
  const scale = fitMapScale(
    [
      { latitude: 0, longitude: 0 },
      { latitude: 40.0034, longitude: 116.3288 }
    ],
    VIEWPORT,
    14
  );
  assert.equal(scale, 14, "只剩一个有效点时应当用回退级别");
});

test("result 永远落在 <map> 允许的范围内", () => {
  for (const points of [
    CAMPUS_EXTREMES,
    [
      { latitude: 39.5, longitude: 115.0 },
      { latitude: 41.0, longitude: 117.0 }
    ],
    [
      { latitude: 40.003, longitude: 116.328 },
      { latitude: 40.00301, longitude: 116.32801 }
    ]
  ]) {
    const scale = fitMapScale(points, VIEWPORT, 17);
    assert.ok(
      scale >= MIN_MAP_SCALE && scale <= MAX_MAP_SCALE,
      `级别越界：${scale}`
    );
  }
});

test("clampScale 把越界与非有限值收进范围", () => {
  assert.equal(clampScale(0), MIN_MAP_SCALE);
  assert.equal(clampScale(99), MAX_MAP_SCALE);
  // 单点分支里 Math.log2 可能得到 Infinity。
  assert.equal(clampScale(Number.POSITIVE_INFINITY), MAX_MAP_SCALE);
  assert.equal(clampScale(Number.NaN), MAX_MAP_SCALE);
  assert.equal(clampScale(16), 16);
});

// ---------------------------------------------------------------- 筛选

test("all 保留两种类型", () => {
  const result = selectMapItems(
    [item({ id: "a" }), item({ id: "b", type: "lost" })],
    "all"
  );
  assert.equal(result.total, 2);
  assert.equal(result.mappable.length, 2);
});

test("lost / found 只留对应类型", () => {
  const items = [
    item({ id: "a", type: "found" }),
    item({ id: "b", type: "lost" }),
    item({ id: "c", type: "lost" })
  ];
  assert.equal(selectMapItems(items, "lost").total, 2);
  assert.equal(selectMapItems(items, "found").total, 1);
});

test("没有坐标的条目算进 unmappable，但不进 mappable", () => {
  const result = selectMapItems(
    [
      item({ id: "a" }),
      item({ id: "b", latitude: null, longitude: null, coordinateSource: "none" })
    ],
    "all"
  );
  assert.equal(result.mappable.length, 1);
  assert.equal(result.unmappable, 1);
  assert.equal(result.total, 2);
  assert.equal(result.mappable[0].id, "a");
});

test("unmappable 只统计筛选之后剩下的（切到招领时不该算上寻物的）", () => {
  const result = selectMapItems(
    [
      // 寻物、没坐标 —— 切到招领时不该被算进「N 条未标位置」
      item({ id: "lost-no-coord", type: "lost", latitude: null, longitude: null }),
      // 招领、有坐标
      item({ id: "found-mapped", type: "found" }),
      // 招领、没坐标 —— 这个该被算上
      item({
        id: "found-no-coord",
        type: "found",
        latitude: null,
        longitude: null
      })
    ],
    "found"
  );
  assert.equal(result.total, 2, "招领共有 2 条");
  assert.equal(result.mappable.length, 1);
  assert.equal(result.unmappable, 1, "只算招领里没坐标的那一条");
});

test("mappable 保持原有顺序（标记下标要能回查到条目）", () => {
  const result = selectMapItems(
    [item({ id: "a" }), item({ id: "b" }), item({ id: "c" })],
    "all"
  );
  assert.deepEqual(
    result.mappable.map((i) => i.id),
    ["a", "b", "c"]
  );
});

test("空列表不报错，且各项计数都是 0", () => {
  const result = selectMapItems([], "all");
  assert.deepEqual(result, { mappable: [], unmappable: 0, total: 0 });
});

test("筛选是纯函数：不修改传入的数组", () => {
  const items = [item({ id: "a" }), item({ id: "b", type: "lost" })];
  const before = items.length;
  selectMapItems(items, "lost");
  assert.equal(items.length, before);
  assert.equal(items[1].id, "b");
});

// ---------------------------------------------------------------- 来源统计

test("countBySource 只数能上图的条目", () => {
  const counts = countBySource([
    item({ id: "a", coordinateSource: "user" }),
    item({ id: "b", coordinateSource: "dictionary" }),
    item({ id: "c", coordinateSource: "dictionary" }),
    // 没坐标：不算进任何一边，否则图例的分母会跟地图上的标记对不上
    item({ id: "d", latitude: null, longitude: null, coordinateSource: "none" })
  ]);
  assert.equal(counts.user, 1);
  assert.equal(counts.estimate, 2);
});

test("countBySource 的和等于标记数量（图例与地图口径一致）", () => {
  const items = [
    item({ id: "a", coordinateSource: "user" }),
    item({ id: "b", coordinateSource: "dictionary" }),
    item({ id: "c", coordinateSource: "unknown" })
  ];
  const counts = countBySource(items);
  const mapped = selectMapItems(items, "all").mappable.length;
  assert.equal(counts.user + counts.estimate, mapped);
});

test("unknown / none 的来源归到「估算」而不是「选点」", () => {
  // 宁可把不明来源说得保守一点：说是估算只是「不够准」，
  // 说成「发布者选点」则是**错误的确定性**，会让人照着去找。
  const counts = countBySource([
    item({ id: "a", coordinateSource: "unknown" }),
    item({ id: "b", coordinateSource: "none" })
  ]);
  assert.equal(counts.user, 0);
  assert.equal(counts.estimate, 2);
});

test("图例文案与图钉分档一致：只有 user 说「发布者选点」", () => {
  assert.equal(sourceLegend("user"), "发布者选点");
  assert.equal(sourceLegend("dictionary"), "地名估算");
  assert.equal(sourceLegend("unknown"), "地名估算");
  assert.equal(sourceLegend("none"), "地名估算");
});
