import assert from "node:assert/strict";
import test from "node:test";
import {
  boxFromCenterAndScale,
  describeView,
  hasMarkerInView,
  shouldAutoRefit,
  shouldSetInitialView,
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

test("用户没动过视野时，数据变化应当重新适配", () => {
  assert.equal(shouldAutoRefit(false), true);
});

test("用户动过视野之后，数据变化不再动它", () => {
  /*
   * 这条是整个修复的核心断言。
   *
   * 之前每次 `loadItems()` / `applyFilter()` 都无条件把视野换成
   * 「按标记算出来的中心 + 缩放」，于是用户下拉刷新、切筛选、
   * 乃至从详情页返回（`onShow` 重新加载）时，地图都被拽回原位。
   * 这里锁定后必须返回 false，否则那三种跳回会全部回来。
   */
  assert.equal(shouldAutoRefit(true), false);
});

test("视野中心取对角线的中点", () => {
  const center = viewBoxCenter(BOX);
  assert.equal(center.latitude, 40.0009);
  assert.ok(Math.abs(center.longitude - 116.32115) < 1e-9);
});

/* ---------------- 要不要定位到标记上 ---------------- */

test("没锁定时应当定位到标记上", () => {
  assert.equal(shouldSetInitialView(false, true), true);
  // 没锁定且还没有视野记录（首次加载）。
  assert.equal(shouldSetInitialView(false, false), true);
});

test("锁定之后不再定位", () => {
  assert.equal(shouldSetInitialView(true, true), false);
});

test("锁定但还没有任何视野记录时，仍然要定位一次", () => {
  /*
   * 这条对应一个真实场景：首页那个地图面板默认收起，用户在展开**之前**
   * 就改过筛选。数据在收起期间变了，按「锁定了就别动」会跳过定位，
   * 等他人展开时看到的还是初始的校园中心 —— 与当前筛选无关的一片地方。
   *
   * 「锁」是为了别覆盖**已经存在**的用户视野；一次都还没有的时候，
   * 没有什么可保护的，该定位就定位。
   */
  assert.equal(shouldSetInitialView(true, false), true);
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
