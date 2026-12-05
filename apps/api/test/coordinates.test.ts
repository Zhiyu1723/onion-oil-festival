/**
 * 坐标写入路径的边界测试。
 *
 * ## 为什么这段值得单独测
 *
 * 坐标有**三条**进入数据库的路径（用户发布、用户编辑、管理页编辑），
 * 每条都要过同一套校验。任何一条漏校验，坏坐标就会进库并参与距离计算，
 * 把「附近」结果整体带偏 —— 而且**不会报任何错**，只是结果悄悄错了。
 * 这类 bug 只能靠测试拦住。
 *
 * 重点在「半对坐标」和「不在校园范围」这两种情况：
 * 前者静默丢弃会让用户以为标上了位置，后者会把排序彻底带偏。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { CAMPUS_BOUNDS, parseCoordinates } from "../src/coordinates.js";

test("两个都不给 → 返回 null（用户没标位置是合法状态）", () => {
  assert.equal(parseCoordinates(undefined, undefined), null);
  assert.equal(parseCoordinates(null, null), null);
  assert.equal(parseCoordinates("", ""), null);
});

test("只给一个 → 报错，而不是静默丢弃", () => {
  // 静默丢弃会让用户以为位置标上了。必须让它失败得明显。
  assert.throws(() => parseCoordinates(40.0034, undefined), /不完整/);
  assert.throws(() => parseCoordinates(undefined, 116.3288), /不完整/);
  assert.throws(() => parseCoordinates(40.0034, null), /不完整/);
  assert.throws(() => parseCoordinates("", 116.3288), /不完整/);
});

test("(0,0) → 报错并给出「定位失败」的明确提示", () => {
  // 定位失败的典型返回值。如果不挡住，所有失败条目会聚到几内亚湾同一点。
  assert.throws(() => parseCoordinates(0, 0), /定位失败/);
});

test("合法坐标 → 原样返回数字", () => {
  const r = parseCoordinates(40.0034, 116.3288);
  assert.deepEqual(r, { latitude: 40.0034, longitude: 116.3288 });

  // 字符串数字也要接受（表单/JSON 里常见）
  const s = parseCoordinates("40.0034", "116.3288");
  assert.deepEqual(s, { latitude: 40.0034, longitude: 116.3288 });
});

test("超出校园范围 → 报错", () => {
  // 上海
  assert.throws(() => parseCoordinates(31.23, 121.47), /超出校园范围/);
  // 北京其他区（北大一带）
  assert.throws(() => parseCoordinates(39.99, 116.31 - 0.5), /超出校园范围/);
  // 经纬度写反 —— 这是最隐蔽的一种错法
  assert.throws(() => parseCoordinates(116.3288, 40.0034), /超出校园范围/);
});

test("校园包围盒的边界值本身是允许的", () => {
  const { minLatitude, maxLatitude, minLongitude, maxLongitude } = CAMPUS_BOUNDS;
  assert.ok(parseCoordinates(minLatitude, minLongitude));
  assert.ok(parseCoordinates(maxLatitude, maxLongitude));
});

test("非数值 → 报错而不是变成 NaN 进库", () => {
  assert.throws(() => parseCoordinates("abc", 116.3288), /格式不正确/);
  assert.throws(() => parseCoordinates(40.0034, "abc"), /格式不正确/);
  assert.throws(() => parseCoordinates(NaN, 116.3288), /格式不正确/);
  assert.throws(() => parseCoordinates(40.0034, Infinity), /格式不正确/);
  // 对象/数组不该被当成数字
  assert.throws(() => parseCoordinates({}, 116.3288), /格式不正确/);
  assert.throws(() => parseCoordinates([40.0034], 116.3288), /格式不正确/);
});

test("清华园实际坐标都在允许范围内", () => {
  // 用 landmarks.ts 里真实用到的几个点，确认包围盒没有收得太紧。
  const realPoints: Array<[number, number]> = [
    [40.0034, 116.3288], // 六教
    [40.0022, 116.3203], // 图书馆
    [40.0001, 116.3185], // 二校门
    [40.0069, 116.3238], // 紫荆操场
    [39.9983, 116.3162] // 西区食堂
  ];
  for (const [lat, lon] of realPoints) {
    assert.ok(
      parseCoordinates(lat, lon),
      `真实的清华坐标 (${lat}, ${lon}) 不该被判为超出范围`
    );
  }
});
