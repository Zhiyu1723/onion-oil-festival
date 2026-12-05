/**
 * 校园地点字典与地名解析的测试。
 *
 * ## 为什么先写测试
 *
 * 地名模糊匹配的难点不在「能匹配」而在「**不能误匹配**」。
 * 校园地名里有大量互相包含的陷阱：
 *
 *   一教 vs 十一教      九教 vs 十九教
 *   二教 vs 十二教      三教 vs 十三教
 *   图书馆 vs 图书馆北馆
 *   东区食堂 vs 西区食堂
 *
 * 朴素的 n-gram 相似度会把「一教」和「十一教」算得很像 —— 因为它们确实
 * 共享全部字符。但这两个地方在校园里离得很远，匹配错了比匹配不上更糟：
 * 用户会跑到错误的地点去找丢失的东西。
 *
 * 所以这里把「必须区分」的用例先钉死，再实现算法去满足它们。
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  CAMPUS_LANDMARKS,
  haversineMeters,
  normalizePlaceText,
  resolveLandmark
} from "../src/landmarks.js";

test("标准名与常见别名都能解析到同一地点", () => {
  const cases: Array<[string, string]> = [
    ["六教", "liujiao"],
    ["第六教学楼", "liujiao"],
    ["六号楼", "liujiao"],
    ["六教A座", "liujiao"],
    ["六教 A 座三层", "liujiao"],
    ["三教", "sanjiao"],
    ["第三教学楼", "sanjiao"],
    ["图书馆", "tushuguan"],
    ["老图书馆", "tushuguan"],
    ["二校门", "erxiaomen"],
    ["二校门 东侧", "erxiaomen"]
  ];

  for (const [input, expectedId] of cases) {
    const hit = resolveLandmark(input);
    assert.ok(hit, `「${input}」应该能解析到地点，实际返回 null`);
    assert.equal(hit.landmark.id, expectedId, `「${input}」应解析到 ${expectedId}`);
  }
});

test("图书馆的北馆/李文正馆是独立建筑，不与图书馆混同", () => {
  // 清华的图书馆由北馆（老馆）与李文正馆（新馆）等组成，是不同建筑。
  // 把它们并成一个坐标，会让「附近匹配」把两边的东西算成同一处。
  const beiguan = resolveLandmark("图书馆北馆");
  assert.ok(beiguan, "「图书馆北馆」应能解析");
  assert.equal(beiguan.landmark.id, "tushuguanbeiguan");

  const main = resolveLandmark("图书馆");
  assert.ok(main, "「图书馆」应能解析");
  assert.notEqual(
    main.landmark.id,
    beiguan.landmark.id,
    "「图书馆」与「图书馆北馆」必须是两个地点"
  );

  const liwenzheng = resolveLandmark("李文正馆");
  assert.ok(liwenzheng, "「李文正馆」应能解析");
  assert.notEqual(liwenzheng.landmark.id, main.landmark.id);
  assert.notEqual(liwenzheng.landmark.id, beiguan.landmark.id);
});

test("未指定方向的输入落到泛称条目，而不是某个方向分馆", () => {
  // 关键区分：「图书馆」应该落到泛称的「图书馆」，而不是「图书馆北馆」。
  //
  // 注意这里不能比较 confidence 大小 —— 我第一版就是这么写的，结果错了：
  // 「图书馆」和「图书馆北馆」各自都是精确匹配，置信度都是 1.000，
  // 两者之间没有大小关系可比。真正要断言的是**落到哪个条目**。
  const main = resolveLandmark("图书馆");
  assert.ok(main, "「图书馆」应能解析");
  assert.equal(
    main.landmark.id,
    "tushuguan",
    "未指定方向时不应落到「图书馆北馆」"
  );

  // 而一旦指明方向，就必须落到对应的分馆。
  const beiguan = resolveLandmark("图书馆北馆");
  assert.ok(beiguan);
  assert.equal(beiguan.landmark.id, "tushuguanbeiguan");
});

test("指定了方向就必须落到该方向，不能退回无方向条目", () => {
  const beiguan = resolveLandmark("图书馆北");
  assert.ok(beiguan, "「图书馆北」应解析到北馆");
  assert.equal(
    beiguan.landmark.id,
    "tushuguanbeiguan",
    "指明了「北」就不该落到泛指的「图书馆」"
  );

  // 反方向不能落到同一处
  const nanguan = resolveLandmark("图书馆南馆");
  assert.ok(nanguan);
  assert.notEqual(nanguan.landmark.id, beiguan.landmark.id);
});

test("互相包含的地名不能混为一谈", () => {
  // 这是这套逻辑里最容易错、后果最严重的地方。
  const mustDiffer: Array<[string, string]> = [
    ["一教", "十一教"],
    ["二教", "十二教"],
    ["三教", "十三教"],
    ["九教", "十九教"],
    ["图书馆", "图书馆北馆"],
    ["东区食堂", "西区食堂"],
    ["紫荆公寓", "紫荆操场"]
  ];

  for (const [a, b] of mustDiffer) {
    const ra = resolveLandmark(a);
    const rb = resolveLandmark(b);
    assert.ok(ra && rb, `「${a}」和「${b}」都应能解析`);
    assert.notEqual(
      ra.landmark.id,
      rb.landmark.id,
      `「${a}」和「${b}」被错误地解析成同一个地点 ${ra.landmark.id}`
    );
  }
});

test("不在字典里的地点返回 null，而不是硬凑一个最近邻", () => {
  // 张冠李戴比返回 null 更糟：用户会跑去错误的地点。
  for (const text of ["中关村地铁站", "五道口", "完全不存在的地方", "北京大学"]) {
    assert.equal(
      resolveLandmark(text),
      null,
      `「${text}」不在校园字典里，应该返回 null`
    );
  }
});

test("空输入与纯符号不抛异常", () => {
  for (const text of ["", "   ", "！！！", "···", "???"]) {
    assert.doesNotThrow(() => resolveLandmark(text));
    assert.equal(resolveLandmark(text), null);
  }
});

test("normalizePlaceText 会去掉修饰词、统一数字与大小写", () => {
  const same: Array<[string, string]> = [
    ["第六教学楼", "6教"],
    ["二教", "2 教"],
    ["图书馆附近", "图书馆"],
    ["六教A座三层", "六教a座"],
    ["  三教  ", "三教"]
  ];
  for (const [a, b] of same) {
    assert.equal(
      normalizePlaceText(a),
      normalizePlaceText(b),
      `「${a}」与「${b}」规范化后应相同`
    );
  }
});

test("haversineMeters 的距离合理", () => {
  // 同一地点距离为 0
  assert.equal(haversineMeters(40.0, 116.3, 40.0, 116.3), 0);

  // 纬度相差 0.001 度 ≈ 111 米（地球子午线 1 度约 111.2km）
  const d = haversineMeters(40.0, 116.3, 40.001, 116.3);
  assert.ok(d > 100 && d < 120, `0.001 度纬度应约 111 米，实际 ${d.toFixed(1)} 米`);

  // 对称性
  const ab = haversineMeters(40.0, 116.3, 40.01, 116.32);
  const ba = haversineMeters(40.01, 116.32, 40.0, 116.3);
  assert.ok(Math.abs(ab - ba) < 0.001, "距离应满足对称性");
});

test("字典自身自洽：id 唯一、坐标在合理范围、别名不冲突", () => {
  const ids = new Set<string>();
  const names = new Map<string, string>();

  for (const landmark of CAMPUS_LANDMARKS) {
    assert.ok(!ids.has(landmark.id), `重复的地点 id：${landmark.id}`);
    ids.add(landmark.id);

    assert.ok(
      landmark.latitude > 39.9 && landmark.latitude < 40.1,
      `${landmark.name} 的纬度 ${landmark.latitude} 不像清华园范围`
    );
    assert.ok(
      landmark.longitude > 116.2 && landmark.longitude < 116.5,
      `${landmark.name} 的经度 ${landmark.longitude} 不像清华园范围`
    );

    // 规范名与所有别名都不能撞车
    for (const label of [landmark.name, ...landmark.aliases]) {
      const normalized = normalizePlaceText(label);
      const owner = names.get(normalized);
      assert.ok(
        !owner || owner === landmark.id,
        `「${label}」同时属于 ${owner} 和 ${landmark.id}，别名冲突`
      );
      names.set(normalized, landmark.id);
    }
  }
});

test("每个地点都有可辨识的别名，且别名不重复于其它地点的标准名", () => {
  for (const landmark of CAMPUS_LANDMARKS) {
    assert.ok(
      landmark.aliases.length > 0,
      `${landmark.name} 没有任何别名，用户几乎不可能准确输入标准名`
    );
  }
});
