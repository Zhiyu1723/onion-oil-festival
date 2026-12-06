import assert from "node:assert/strict";
import test from "node:test";
import {
  boxFromCenterAndScale,
  CAMPUS_SCOPE_CORNERS,
  describeView,
  fitPointsFor,
  hasMarkerInView,
  viewBoxCenter,
  viewBoxSpanMeters,
  type ViewBox
} from "../miniprogram/utils/map-view.js";

/**
 * 一块典型的视野：清华园内约 200m × 200m 的一小片。
 *
 * 数值取自校园真实坐标量级（约 40.00N、116.32E），这样距离换算
 * 走的是与线上同一套参数，而不是碰巧在赤道上通过。
 */
const BOX: ViewBox = {
  southwest: { latitude: 40.0, longitude: 116.32 },
  northeast: { latitude: 40.0018, longitude: 116.3223 }
};

test("视野中心取对角线的中点", () => {
  const center = viewBoxCenter(BOX);
  assert.equal(center.latitude, 40.0009);
  assert.ok(Math.abs(center.longitude - 116.32115) < 1e-9);
});

/* ---------------- 「回到全部」交给地图适配的坐标 ---------------- */

test("标记够多时，原样交给地图，不掺校园范围", () => {
  /*
   * 这一点很重要：用户为了看清某片密集区按「回到全部」时，
   * 不该被拉到全校视野。点够多时按真实包围盒适配即可。
   */
  const markers = [
    { latitude: 40.002, longitude: 116.321 },
    { latitude: 40.003, longitude: 116.322 }
  ];
  const points = fitPointsFor(markers);

  assert.equal(points.length, 2);
  assert.deepEqual(points, markers);
});

test("只有一个标记时补上校园对角点，避免怼到最大级别", () => {
  /*
   * 只有一个点时包围盒退化成**一个点**，`includePoints` 会适配到最大
   * 缩放级别 —— 用户按「回到全部」看到的是一栋楼贴脸放大，比不按更糟。
   */
  const points = fitPointsFor([{ latitude: 40.002, longitude: 116.321 }]);

  assert.equal(points.length, 3);
  // 原标记仍然在里面（不能被校园点挤掉）。
  assert.ok(
    points.some((point) => point.latitude === 40.002 && point.longitude === 116.321)
  );
  // 补进来的是真实的校园对角点。
  for (const corner of CAMPUS_SCOPE_CORNERS) {
    assert.ok(
      points.some(
        (point) =>
          point.latitude === corner.latitude &&
          point.longitude === corner.longitude
      ),
      `应当补上校园对角点 ${corner.latitude}/${corner.longitude}`
    );
  }
});

test("一个标记都没有时，落点是整个校园而不是空数组", () => {
  /*
   * 空数组交给 `includePoints` 会失败（没有可用坐标），地图留在原地 ——
   * 用户按了按钮却什么都没发生。给校园范围是这里唯一合理的落点。
   */
  const points = fitPointsFor([]);
  assert.equal(points.length, CAMPUS_SCOPE_CORNERS.length);
  assert.deepEqual(points, [...CAMPUS_SCOPE_CORNERS]);
});

test("不可用的坐标（0/0、NaN）不算标记，同样会补校园点", () => {
  /*
   * 服务端的老数据可能没有坐标。如果把它当成一个正常标记，
   * 包围盒会被 (0,0) 撑到几内亚湾去 —— 地图飞到非洲。
   */
  const points = fitPointsFor([{ latitude: 0, longitude: 0 }]);
  assert.equal(points.length, CAMPUS_SCOPE_CORNERS.length);
  assert.ok(
    !points.some((point) => point.latitude === 0 && point.longitude === 0),
    "不可用的坐标不该被交给地图"
  );
});

test("两个不可用坐标 + 一个真实标记：真实标记仍然被保留", () => {
  const points = fitPointsFor([
    { latitude: 0, longitude: 0 },
    { latitude: 40.0025, longitude: 116.3215 },
    { latitude: Number.NaN, longitude: 116.32 }
  ]);

  assert.ok(
    points.some(
      (point) => point.latitude === 40.0025 && point.longitude === 116.3215
    )
  );
  assert.equal(points.length, 3);
});

test("视野尺度用对角线距离，且折算经度收缩", () => {
  const span = viewBoxSpanMeters(BOX);

  /*
   * 200m(纬向) + 约 196m(经向，按 40°N 的 cos 收缩) 的对角线约 280m。
   *
   * 上界卡在 300 是为了抓「忘了折算 cos」这类错误：不折算的话
   * 经向会算成约 256m，对角线变成约 324m —— 超过这个上界。
   */
  assert.ok(span > 260, `对角线应当大于 260 米，实际 ${span}`);
  assert.ok(span < 300, `对角线应当小于 300 米（否则经度没按纬度收缩），实际 ${span}`);
});

test("视野描述是一句带米数的话，不需要地点字典", () => {
  const text = describeView(BOX);
  assert.match(text, /^这一屏约 \d+ 米$/);
});

test("视野描述把米数取整到 10 米，不显示小数", () => {
  assert.equal(describeView(BOX), "这一屏约 280 米");
});

test("看不到任何视野信息时不硬凑一个数字", () => {
  /*
   * 退化输入：宽高为 0、或坐标不是有限数时，不要显示「这一屏约 0 米」
   * 或「约 NaN 米」。地图刚创建、`getRegion` 还没回来的瞬间会走到这里。
   */
  const degenerate: ViewBox = {
    southwest: { latitude: 40.0, longitude: 116.32 },
    northeast: { latitude: 40.0, longitude: 116.32 }
  };
  assert.equal(describeView(degenerate), "校园地图");

  const notFinite: ViewBox = {
    southwest: { latitude: Number.NaN, longitude: 116.32 },
    northeast: { latitude: 40.0, longitude: 116.32 }
  };
  assert.equal(describeView(notFinite), "校园地图");
});

test("视野里有点就认出来", () => {
  assert.equal(
    hasMarkerInView(BOX, [{ latitude: 40.0009, longitude: 116.3211 }]),
    true
  );
});

test("视野外的点不算", () => {
  assert.equal(
    hasMarkerInView(BOX, [{ latitude: 39.9, longitude: 116.4 }]),
    false
  );
});

test("边界上的点算在视野内", () => {
  /*
   * 用「屏幕上有没有」的标准判：正好落在边界的点，用户在屏幕边缘
   * 是看得见的。若这里判成不可见，会冒出「这一屏没有东西」的
   * 提示，而屏幕上明明有个图钉。
   */
  assert.equal(
    hasMarkerInView(BOX, [{ latitude: 40.0, longitude: 116.32 }]),
    true
  );
  assert.equal(
    hasMarkerInView(BOX, [{ latitude: 40.0018, longitude: 116.3223 }]),
    true
  );
});

test("坐标不可用的标记不算在任何视野里", () => {
  // 老数据没有坐标（null）。它们本来就不上图，不该被算成「视野里有东西」。
  assert.equal(
    hasMarkerInView(BOX, [
      { latitude: Number.NaN, longitude: Number.NaN },
      { latitude: 0, longitude: 0 }
    ]),
    false
  );
});

test("视野盒的角点顺序颠倒时仍然正确", () => {
  /*
   * `getRegion` 正常会给 southwest/northeast，但不要依赖调用方
   * 一定按这个顺序传：`<map>` 在旋转或某些机型上回传的角点顺序
   * 不一定可靠。用 min/max 兜住，而不是假设 southwest 一定更小。
   */
  const flipped: ViewBox = {
    southwest: { latitude: 40.0018, longitude: 116.3223 },
    northeast: { latitude: 40.0, longitude: 116.32 }
  };
  assert.equal(
    hasMarkerInView(flipped, [{ latitude: 40.0009, longitude: 116.3211 }]),
    true
  );
});

/* ---------------- 按中心与级别估视野（getRegion 的兜底） ---------------- */

test("估出来的视野盒以给定中心为中心", () => {
  const center = { latitude: 40.0, longitude: 116.32 };
  const box = boxFromCenterAndScale(center, 16, { width: 375, height: 420 });

  const actual = viewBoxCenter(box);
  assert.ok(
    Math.abs(actual.latitude - center.latitude) < 1e-9,
    "纬度中心应当与给定中心一致"
  );
  assert.ok(
    Math.abs(actual.longitude - center.longitude) < 1e-9,
    "经度中心应当与给定中心一致"
  );
});

test("scale 16 且高 420 时，纬向跨度约等于视口高度", () => {
  const box = boxFromCenterAndScale(
    { latitude: 40.0, longitude: 116.32 },
    16,
    { width: 375, height: 420 }
  );
  const latSpanMeters =
    (box.northeast.latitude - box.southwest.latitude) * 111_320;

  /*
   * scale 16 的定义就是「1 逻辑像素 ≈ 1 米」，所以高 420px 的视口
   * 在纬向上就应当是 420 米。这条断言把这个换算基准钉住：
   * 改了 `metersPerPixel` 的指数而忘了改这里，会立刻变红。
   */
  assert.ok(
    Math.abs(latSpanMeters - 420) < 1,
    `纬向跨度应当约 420 米，实际 ${latSpanMeters}`
  );
});

test("每放大一级，跨度减半", () => {
  const viewport = { width: 375, height: 420 };
  const center = { latitude: 40.0, longitude: 116.32 };
  const at15 = boxFromCenterAndScale(center, 15, viewport);
  const at16 = boxFromCenterAndScale(center, 16, viewport);

  const span15 = at15.northeast.latitude - at15.southwest.latitude;
  const span16 = at16.northeast.latitude - at16.southwest.latitude;

  assert.ok(
    Math.abs(span15 / span16 - 2) < 1e-9,
    `15 级的跨度应当是 16 级的两倍，实际比值 ${span15 / span16}`
  );
});

test("经向跨度按纬度收缩，比纬向更窄", () => {
  const box = boxFromCenterAndScale(
    { latitude: 40.0, longitude: 116.32 },
    16,
    { width: 375, height: 375 }
  );
  const latSpan = box.northeast.latitude - box.southwest.latitude;
  const lonSpan = box.northeast.longitude - box.southwest.longitude;

  /*
   * 同一个视口宽高下，经度一度对应的米数只有纬度的 cos(40°) ≈ 0.766 倍，
   * 所以同样的米数要跨越**更多**经度。不折算的话两者会相等，
   * 而那时「这一屏约 N 米」在东西向上就是错的。
   */
  assert.ok(
    lonSpan > latSpan,
    `经向跨度应当大于纬向（每度米数更少），实际 ${lonSpan} vs ${latSpan}`
  );
  const ratio = lonSpan / latSpan;
  assert.ok(
    Math.abs(ratio - 1 / Math.cos((40 * Math.PI) / 180)) < 1e-6,
    `收缩比例应当是 1/cos(纬度)，实际 ${ratio}`
  );
});
