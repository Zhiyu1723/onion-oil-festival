/**
 * 客户端与服务端的距离计算必须给出**同一个数**。
 *
 * ## 为什么要专门测这个
 *
 * 两边的实现是各自独立写的一份（小程序不能 import 服务端代码），
 * 注释里写着「照抄服务端」，但地球半径常数一开始就不一样
 * （6371000 vs 6371008.8）。这种偏差单看数字毫无感觉，
 * 一旦距离被用来排序就会露出矛盾：服务端排好序，客户端显示，
 * 可能出现「上面一条 300 米、下面一条 290 米」。
 *
 * 所以这里直接拿服务端的实现当基准逐点比对 —— 只要有一边被改动
 * 而另一边没跟上，这条测试就会红。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { haversineMeters } from "../../api/src/landmarks.js";
import { distanceMeters, formatDistance } from "../miniprogram/utils/location.js";

/** 校园及周边的若干点对，含长距离与近重合的情况。 */
const PAIRS: Array<[string, [number, number], [number, number]]> = [
  ["六教 → 图书馆", [40.0034, 116.3288], [40.0022, 116.3203]],
  ["校园中心 → 东北门", [40.0001, 116.3185], [40.0025, 116.335]],
  ["同一点", [40.0034, 116.3288], [40.0034, 116.3288]],
  ["跨城市（北京→上海）", [39.9042, 116.4074], [31.2304, 121.4737]],
  ["赤道附近", [0.0001, 0.0001], [0.0002, 0.0002]],
  ["高纬（漠河）", [52.97, 122.53], [53.1, 122.9]],
  ["经度相差 180 度", [40, 0], [40, 180]]
];

test("客户端与服务端的距离函数逐点一致", () => {
  for (const [label, [lat1, lon1], [lat2, lon2]] of PAIRS) {
    const client = distanceMeters(
      { latitude: lat1, longitude: lon1 },
      { latitude: lat2, longitude: lon2 }
    );
    const server = haversineMeters(lat1, lon1, lat2, lon2);

    assert.equal(
      client,
      server,
      `${label}：客户端 ${client} 与服务端 ${server} 不一致 —— ` +
        `两边的半径常数或公式被改歪了`
    );
  }
});

test("距离是对称的，且自己到自己为 0", () => {
  const a = { latitude: 40.0034, longitude: 116.3288 };
  const b = { latitude: 40.0022, longitude: 116.3203 };

  assert.equal(distanceMeters(a, b), distanceMeters(b, a));
  assert.equal(distanceMeters(a, a), 0);
});

test("校园尺度上的距离量级合理", () => {
  // 六教与图书馆手估坐标相距约 700 多米；这条用来兜住
  // 「单位写错（弧度/度混用）导致差好几个数量级」这类错误。
  const meters = distanceMeters(
    { latitude: 40.0034, longitude: 116.3288 },
    { latitude: 40.0022, longitude: 116.3203 }
  );
  assert.ok(
    meters > 500 && meters < 1000,
    `六教到图书馆应在 500~1000 米之间，实际 ${meters}`
  );
});

test("formatDistance 的分档与边界", () => {
  // 距离为 0 时不能说「0 米」，用户会以为出错了。
  assert.equal(formatDistance(0), "就在附近");
  assert.equal(formatDistance(49), "就在附近");
  assert.equal(formatDistance(50), "约 50 米");
  // 取整到 10 米，避免定位误差之下的假精确。
  assert.equal(formatDistance(143), "约 140 米");
  assert.equal(formatDistance(999), "约 1000 米");
  assert.equal(formatDistance(1000), "约 1.0 公里");
  assert.equal(formatDistance(7360), "约 7.4 公里");
});

test("formatDistance 对缺失值返回空串而不是 NaN", () => {
  for (const value of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(
      formatDistance(value),
      "",
      `${String(value)} 不应渲染成文字`
    );
  }
});
