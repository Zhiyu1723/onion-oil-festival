/**
 * 空间加成接入排序后的行为测试。
 *
 * 这里验证的是**产品行为**，不是数学：
 *   1. 不传参照点时，排序结果必须和加空间功能之前**完全一致**（向后兼容）
 *   2. 传了参照点，附近的那条要排到前面
 *   3. 加成不能盖过明显的文字相关性差距
 *   4. 坐标缺失 / (0,0) 时必须静默降级，不影响任何结果
 */
import assert from "node:assert/strict";
import test from "node:test";
import { rankFuzzySearch, rankPossibleMatches } from "../src/matching.js";

// 清华园两个相距约 700 米的点（gcj02）
const LIUJIAO = { latitude: 40.0034, longitude: 116.3288 };
const TUSHUGUAN = { latitude: 40.0022, longitude: 116.3203 };

function item(overrides: Record<string, unknown>) {
  return {
    id: "x",
    type: "found" as const,
    title: "捡到一张校园卡",
    category: "证件卡片",
    location: "六教",
    occurredAt: "2026-12-01T10:00:00.000Z",
    description: "在教室捡到的",
    latitude: null,
    longitude: null,
    ...overrides
  };
}

test("不传参照点时，结果与没有空间功能时一致（向后兼容）", () => {
  const items = [
    item({ id: "a", location: "六教", ...LIUJIAO }),
    item({ id: "b", location: "图书馆", ...TUSHUGUAN })
  ];

  const withoutOrigin = rankFuzzySearch("校园卡", items);
  // 显式传 null 必须和完全省略等价
  const withNull = rankFuzzySearch("校园卡", items, 60, null);

  assert.deepEqual(
    withoutOrigin.map((m) => [m.item.id, m.score]),
    withNull.map((m) => [m.item.id, m.score]),
    "省略参照点与显式传 null 必须完全等价"
  );
});

test("传了参照点后，同分条目里近的排前面", () => {
  // 两条文字完全相同，只有位置不同 —— 这样差异只可能来自距离。
  const items = [
    item({ id: "far", location: "图书馆", ...TUSHUGUAN }),
    item({ id: "near", location: "六教", ...LIUJIAO })
  ];

  const ranked = rankFuzzySearch("校园卡", items, 60, LIUJIAO);
  assert.equal(
    ranked[0]?.item.id,
    "near",
    "文字相同时，离参照点近的那条应排前面"
  );

  const nearScore = ranked.find((m) => m.item.id === "near")?.score ?? 0;
  const farScore = ranked.find((m) => m.item.id === "far")?.score ?? 0;
  assert.ok(nearScore > farScore, `近的分数应更高：${nearScore} vs ${farScore}`);
});

test("附近加成不会盖过明显的文字相关性差距", () => {
  // 「near」位置很近但文字完全不相关；「far」位置远但文字高度吻合。
  // 用户的诉求是「找回我的东西」，所以文字相关的必须赢。
  const items = [
    item({
      id: "near",
      title: "捡到一个黑色耳机盒",
      category: "数码电子",
      description: "蓝牙耳机充电盒",
      location: "六教",
      ...LIUJIAO
    }),
    item({
      id: "far",
      title: "捡到一张校园卡",
      category: "证件卡片",
      description: "校园卡，姓名王同学",
      location: "图书馆",
      ...TUSHUGUAN
    })
  ];

  const ranked = rankFuzzySearch("校园卡 证件卡片", items, 60, LIUJIAO);
  assert.equal(
    ranked[0]?.item.id,
    "far",
    "文字相关的条目必须盖过只是离得近的条目"
  );
});

test("坐标缺失或为 (0,0) 时静默降级，条目仍会返回", () => {
  const items = [
    item({ id: "no-coord", latitude: null, longitude: null }),
    item({ id: "null-island", latitude: 0, longitude: 0 }),
    item({ id: "has-coord", ...LIUJIAO })
  ];

  const ranked = rankFuzzySearch("校园卡", items, 60, LIUJIAO);
  const ids = ranked.map((m) => m.item.id);

  // 三者都不该因为坐标问题被丢弃
  assert.ok(ids.includes("no-coord"), "无坐标的条目不应被丢弃");
  assert.ok(ids.includes("null-island"), "(0,0) 的条目不应被丢弃");
  assert.ok(ids.includes("has-coord"), "有坐标的条目不应被丢弃");
});

test("(0,0) 不会被当成「离参照点很近」", () => {
  // 如果忘了挡 null island，(0,0) 与任何点的距离都是几千公里，
  // 它会被判为「很远」而拿不到加成 —— 那样虽然也不错，
  // 但如果参照点本身是 (0,0)，所有条目距离都是 0，排序会被彻底污染。
  // 这里验证后一种情况：参照点无效时，所有条目一视同仁。
  const items = [
    item({ id: "a", ...LIUJIAO }),
    item({ id: "b", ...TUSHUGUAN })
  ];

  const ranked = rankFuzzySearch("校园卡", items, 60, {
    latitude: 0,
    longitude: 0
  });

  assert.equal(ranked.length, 2);
  // 无效参照点下，两条的分数应完全由文字决定，即相等
  assert.equal(
    ranked[0]?.score,
    ranked[1]?.score,
    "无效参照点不应让某一条获得加成"
  );
});

test("分数仍落在 0~100 的既有契约内", () => {
  const items = [
    item({ id: "a", title: "校园卡 校园卡 校园卡", ...LIUJIAO }),
    item({ id: "b", ...TUSHUGUAN })
  ];
  for (const match of rankFuzzySearch("校园卡", items, 60, LIUJIAO)) {
    assert.ok(
      match.score >= 0 && match.score <= 100,
      `分数必须落在 0~100，实际 ${match.score}`
    );
  }
});

test("配对排序以源条目自身为参照点，附近的反向条目优先", () => {
  const source = item({
    id: "source",
    type: "lost" as const,
    title: "丢失一张校园卡",
    location: "六教",
    ...LIUJIAO
  });

  const candidates = [
    item({ id: "far-found", type: "found" as const, location: "图书馆", ...TUSHUGUAN }),
    item({ id: "near-found", type: "found" as const, location: "六教", ...LIUJIAO })
  ];

  const ranked = rankPossibleMatches(source, candidates, 20);
  assert.equal(
    ranked[0]?.item.id,
    "near-found",
    "配对场景下，离源条目近的候选应排前面"
  );
});
