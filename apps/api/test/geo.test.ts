/**
 * 空间邻近度测试。
 *
 * 这里最需要钉死的是**边界与脏数据**，而不是正常路径：
 *   - (0,0) 这个「null island」必须被挡住（定位失败的常见返回值）
 *   - 坐标缺失时必须优雅降级成「不加成」而不是抛异常或算成 0 距离
 *   - 加成不能盖过文字相关性
 *   - 包围盒粗筛不能漏掉真在圆内的点（宁可多算，不可漏算）
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  type GeoItem,
  NEAR_FULL_METERS,
  NEAR_MAX_BOOST,
  NEAR_ZERO_METERS,
  isUsableCoordinate,
  nearbyItems,
  proximityMultiplier,
  proximityTo,
  withinBoundingBox
} from "../src/geo.js";

// 清华园中心附近的两个点（gcj02）
const LIUJIAO = { latitude: 40.0034, longitude: 116.3288 };
const TUSHUGUAN = { latitude: 40.0022, longitude: 116.3203 };

test("(0,0) 必须被判为不可用坐标", () => {
  // 这是最重要的一条。定位失败时大量 SDK 返回 (0,0)，
  // 落在几内亚湾。如果不挡，所有定位失败的条目会聚到同一点，
  // 距离全变 0，排序被彻底污染。
  assert.equal(isUsableCoordinate({ latitude: 0, longitude: 0 }), false);

  // 只有一个是 0 仍可用（虽然现实中很罕见）
  assert.equal(isUsableCoordinate({ latitude: 0, longitude: 116.3 }), true);
});

test("缺失与非数值坐标被判为不可用", () => {
  assert.equal(isUsableCoordinate({}), false);
  assert.equal(isUsableCoordinate({ latitude: null, longitude: null }), false);
  assert.equal(isUsableCoordinate({ latitude: undefined, longitude: 116.3 }), false);
  assert.equal(isUsableCoordinate({ latitude: NaN, longitude: 116.3 }), false);
  assert.equal(isUsableCoordinate({ latitude: Infinity, longitude: 116.3 }), false);
  assert.equal(isUsableCoordinate({ latitude: "40.0" as unknown as number, longitude: 116.3 }), false);
});

test("越界坐标被判为不可用", () => {
  assert.equal(isUsableCoordinate({ latitude: 91, longitude: 116.3 }), false);
  assert.equal(isUsableCoordinate({ latitude: -91, longitude: 116.3 }), false);
  assert.equal(isUsableCoordinate({ latitude: 40, longitude: 181 }), false);
  assert.equal(isUsableCoordinate({ latitude: 40, longitude: -181 }), false);
});

test("proximityMultiplier 的分段行为", () => {
  // 满分区间
  assert.equal(proximityMultiplier(0), NEAR_MAX_BOOST);
  assert.equal(proximityMultiplier(NEAR_FULL_METERS), NEAR_MAX_BOOST);

  // 衰减：单调不增，且落在 [1, MAX] 内
  let previous = NEAR_MAX_BOOST;
  for (let d = NEAR_FULL_METERS; d <= NEAR_ZERO_METERS; d += 50) {
    const m = proximityMultiplier(d);
    assert.ok(
      m <= previous + 1e-9,
      `距离增大时乘数不应上升：${d}米 → ${m} > ${previous}`
    );
    assert.ok(m >= 1 && m <= NEAR_MAX_BOOST, `乘数越界：${d}米 → ${m}`);
    previous = m;
  }

  // 超出衰减区间后恒为 1（不惩罚远处的条目）
  assert.equal(proximityMultiplier(NEAR_ZERO_METERS), 1);
  assert.equal(proximityMultiplier(50_000), 1);

  // 脏输入不抛异常
  assert.equal(proximityMultiplier(NaN), 1);
  assert.equal(proximityMultiplier(-100), 1);
});

test("proximityTo 在坐标缺失时优雅降级为不加成", () => {
  const r = proximityTo(LIUJIAO, {});
  assert.equal(r.multiplier, 1, "缺坐标时乘数应为 1（不奖不罚）");
  assert.equal(r.distanceMeters, null);

  const r2 = proximityTo({}, LIUJIAO);
  assert.equal(r2.multiplier, 1);
  assert.equal(r2.distanceMeters, null);

  // (0,0) 也应降级，而不是算出几千公里的距离
  const r3 = proximityTo(LIUJIAO, { latitude: 0, longitude: 0 });
  assert.equal(r3.multiplier, 1);
  assert.equal(r3.distanceMeters, null);
});

test("同一点距离为 0 且拿到满分加成", () => {
  const r = proximityTo(LIUJIAO, LIUJIAO);
  assert.equal(r.distanceMeters, 0);
  assert.equal(r.multiplier, NEAR_MAX_BOOST);
});

test("邻近加成不能盖过一个明显的文字相关性差距", () => {
  // 设计意图的回归测试：加成上限 1.25，意味着
  // 「文字相关性差 30% 以上」时，近的那条不该翻盘。
  // 如果以后有人把 NEAR_MAX_BOOST 调高到能翻盘，这条会失败——
  // 那时应该先想清楚「用户到底要附近的还是要素匹配的」。
  assert.ok(
    NEAR_MAX_BOOST <= 1.3,
    `加成倍率 ${NEAR_MAX_BOOST} 过高，会盖过文字相关性排序`
  );
});

test("nearbyItems 按距离升序返回，且只含半径内的点", () => {
  // 显式标注类型：这里故意混入「没有坐标」和「坐标无效」的条目，
  // 让 TS 去推断会得到不含坐标的联合类型，而那正是我们**想**传进去的东西。
  const items: Array<GeoItem & { id: string }> = [
    { id: "liujiao", ...LIUJIAO },
    { id: "tushuguan", ...TUSHUGUAN },
    { id: "no-coord" },
    { id: "null-island", latitude: 0, longitude: 0 },
    // 上海的坐标，肯定在半径外
    { id: "shanghai", latitude: 31.23, longitude: 121.47 }
  ];

  const found = nearbyItems(LIUJIAO, items, 1000);
  const ids = found.map((f) => f.item.id);

  assert.ok(ids.includes("liujiao"), "六教自己应在结果里");
  assert.ok(!ids.includes("shanghai"), "上海的条目不该出现");
  assert.ok(!ids.includes("no-coord"), "无坐标的条目不该出现");
  assert.ok(!ids.includes("null-island"), "(0,0) 的条目不该出现");

  // 升序
  for (let i = 1; i < found.length; i += 1) {
    const previous = found[i - 1];
    const current = found[i];
    assert.ok(previous && current, "结果数组不应有空洞");
    assert.ok(
      current.distanceMeters >= previous.distanceMeters,
      "结果应按距离升序"
    );
  }
});

test("半径外无结果时返回空数组而不是抛异常", () => {
  const empty = nearbyItems(LIUJIAO, [], 1000);
  assert.deepEqual(empty, []);

  // 参照点无效 → 返回空数组
  assert.deepEqual(nearbyItems({ latitude: 0, longitude: 0 }, [{ ...LIUJIAO }]), []);
});

test("包围盒粗筛不会漏掉圆内的点", () => {
  // 粗筛是矩形，比圆大 —— 所以它可能**多**留一些点（角上的），
  // 但绝不能**漏**掉圆内的点。随机撒点验证这个性质。
  const radius = 800;
  let checked = 0;

  for (let i = 0; i < 400; i += 1) {
    // 在半径附近撒点（含略超出半径的），判据是「圆内 → 必须过粗筛」
    const angle = (i / 400) * Math.PI * 2;
    const d = (i % 40) * 25; // 0 ~ 975 米
    const latOffset = (d / 111_320) * Math.cos(angle);
    const lonOffset =
      (d / (111_320 * Math.cos((LIUJIAO.latitude * Math.PI) / 180))) *
      Math.sin(angle);

    const point = {
      latitude: LIUJIAO.latitude + latOffset,
      longitude: LIUJIAO.longitude + lonOffset
    };

    const viaBox = withinBoundingBox(LIUJIAO, point, radius);
    const viaCircle = nearbyItems(LIUJIAO, [{ ...point }], radius).length > 0;

    if (viaCircle) {
      assert.ok(
        viaBox,
        `点在圆内却被粗筛漏掉（d≈${d}米）：这是必须避免的错误`
      );
      checked += 1;
    }
  }

  assert.ok(checked > 50, `样本量太小，只验证了 ${checked} 个圆内点`);
});

test("跨经度方向的距离换算正确（cos 纬度修正）", () => {
  // 北京纬度约 40°，1 经度 ≈ 111.32km × cos(40°) ≈ 85.3km。
  // 如果忘了 cos 修正，这里会偏大 1.3 倍。用 nearbyItems 反推验证。
  const east = {
    latitude: LIUJIAO.latitude,
    longitude: LIUJIAO.longitude + 0.01 // 约 853 米
  };

  const found = nearbyItems(LIUJIAO, [{ ...east }], 2000);
  assert.equal(found.length, 1);
  const first = found[0];
  assert.ok(first, "应有一个结果");
  const d = first.distanceMeters;
  assert.ok(
    d > 800 && d < 910,
    `东西方向 0.01 经度应约 853 米，实际 ${d.toFixed(1)} 米（若约 1113 米说明漏了 cos 修正）`
  );
});
