/**
 * 地图标记构造与中心点决策的测试。
 *
 * ## 为什么这些纯函数值得测
 *
 * `<map>` 组件的数据格式有几条**静默失败**的约束：写错不报错，
 * 只是标记不显示。这类问题在真机上表现为「地图是空的」，
 * 很难判断是数据没取到、还是格式不对。
 *
 * 具体钉死这几点：
 *   - `marker.id` 必须是**数字**（字符串会被忽略）；
 *   - 坐标必须是数字，缺字段的标记会被整体跳过；
 *   - 传入的 `items` 不应被修改（setData 的数据源被就地改动很难查）。
 *
 * 中心点的兜底逻辑同样重要：没定位时若回落到一个空点，
 * 用户会看到一张空地图，误以为功能坏了。
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { ItemSummary } from "../miniprogram/types.js";
import type { ItemCluster } from "../miniprogram/utils/map-cluster.js";
import {
  buildGroupMarkers,
  buildMarkers,
  buildSingleMarkers,
  CAMPUS_CENTER,
  decodeMarkerId,
  decideMapCenter,
  DEFAULT_MAP_SCALE,
  describeMapScope,
  groupMarkerId,
  mapNoteFor,
  SINGLE_MARKER_BASE,
  singleMarkerId
} from "../miniprogram/utils/map.js";

/** 把若干条目包成一个簇（坐标取平均，与 clusterItems 一致）。 */
function cluster(items: ItemSummary[]): ItemCluster {
  return {
    id: 0,
    items,
    latitude:
      items.reduce((sum, entry) => sum + (entry.latitude ?? 0), 0) / items.length,
    longitude:
      items.reduce((sum, entry) => sum + (entry.longitude ?? 0), 0) / items.length
  };
}

/** 造一个最小可用的条目。 */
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

test("标记的 id 是数字（字符串 id 会被 <map> 忽略）", () => {
  const { markers } = buildMarkers([item(), item({ id: "item-2" })]);
  assert.equal(markers.length, 2);
  for (const marker of markers) {
    assert.equal(
      typeof marker.id,
      "number",
      `marker.id 必须是数字，实际是 ${typeof marker.id}`
    );
  }
  // id 应当互不相同，否则只会显示一个。
  assert.notEqual(markers[0].id, markers[1].id);
});

test("标记的坐标是数字且与条目一致", () => {
  const { markers } = buildMarkers([item()]);
  assert.equal(markers.length, 1);
  assert.equal(typeof markers[0].latitude, "number");
  assert.equal(typeof markers[0].longitude, "number");
  assert.equal(markers[0].latitude, 40.0034);
  assert.equal(markers[0].longitude, 116.3288);
});

test("没有坐标的条目被跳过，但有坐标的仍然显示", () => {
  const { markers, mappedItems } = buildMarkers([
    item({ id: "no-coord", latitude: null, longitude: null }),
    item({ id: "has-coord" })
  ]);

  assert.equal(markers.length, 1, "只有一条能上图");
  assert.equal(mappedItems.length, 1);
  assert.equal(
    mappedItems[0].id,
    "has-coord",
    "跳过的必须是没有坐标的那条"
  );
});

test("(0,0) 不被当成有效坐标", () => {
  // 这是定位失败的典型返回值，落在几内亚湾。
  // 若把它当有效坐标，地图上会出现一个跑到非洲的点，
  // 而且所有定位失败的条目都会叠在同一个位置。
  const { markers } = buildMarkers([
    item({ id: "null-island", latitude: 0, longitude: 0 })
  ]);
  assert.equal(markers.length, 0);
});

test("mappedItems 与 markers 一一对应（点击回查的前提）", () => {
  const items = [
    item({ id: "a", latitude: null, longitude: null }),
    item({ id: "b" }),
    item({ id: "c", latitude: 40.0022, longitude: 116.3203 }),
    item({ id: "d", latitude: null, longitude: null })
  ];
  const { markers, mappedItems } = buildMarkers(items);

  assert.equal(markers.length, 2);
  assert.equal(mappedItems.length, 2);
  // 下标必须对齐，否则点标记会打开错误的条目。
  assert.equal(mappedItems[0].id, "b");
  assert.equal(mappedItems[1].id, "c");
  assert.equal(markers[0].id, 0);
  assert.equal(markers[1].id, 1);
});

test("图钉按坐标来源分档：只有 user 用实心图钉", () => {
  // 这是这次地图功能的核心表达：实心 = 发布者亲手选的点（准），
  // 带内芯 = 从地名推算的估算值（误差可达百米）。
  // 两者画成一样，用户就会照着估算点去找东西。
  const { markers } = buildMarkers([
    item({ id: "user-pin", coordinateSource: "user" }),
    item({ id: "dict-pin", coordinateSource: "dictionary" }),
    item({ id: "unknown-pin", coordinateSource: "unknown" }),
    item({ id: "none-pin", coordinateSource: "none" })
  ]);

  assert.equal(markers[0].iconPath, "/assets/pin-user.png");
  for (const index of [1, 2, 3]) {
    assert.equal(
      markers[index].iconPath,
      "/assets/pin-estimate.png",
      `来源 ${markers[index].iconPath} 应当归到估算图钉（宁可保守）`
    );
  }
});

test("每个标记都有 iconPath（不给的话会退回微信默认的红色水滴）", () => {
  const { markers } = buildMarkers([item(), item({ id: "b" })]);
  for (const marker of markers) {
    assert.ok(
      marker.iconPath && marker.iconPath.length > 0,
      "iconPath 不能为空"
    );
  }
});

test("选中态换成更大的深色图钉，且不影响其它标记", () => {
  const items = [item({ id: "a" }), item({ id: "b" }), item({ id: "c" })];
  const { markers } = buildMarkers(items, { activeIndex: 1 });

  // 选中的那个变大、换 active 图钉
  assert.equal(markers[1].iconPath, "/assets/pin-user-active.png");
  assert.ok(
    markers[1].width > markers[0].width &&
      markers[1].height > markers[0].height,
    "选中态应当更大，否则看不出点的是哪个"
  );

  // 其余两个保持未选中
  assert.equal(markers[0].iconPath, "/assets/pin-user.png");
  assert.equal(markers[2].iconPath, "/assets/pin-user.png");
  assert.equal(markers[0].width, markers[2].width);
});

test("activeIndex 越界时不崩，也不误标其它标记", () => {
  // 切换筛选后原来的下标可能已经不在地图上了。
  const { markers } = buildMarkers([item(), item({ id: "b" })], {
    activeIndex: 99
  });
  assert.equal(markers.length, 2);
  for (const marker of markers) {
    assert.equal(marker.iconPath, "/assets/pin-user.png");
  }
});

test("条目数据不被就地修改", () => {
  const items = [item()];
  const snapshot = JSON.stringify(items);
  buildMarkers(items);
  assert.equal(
    JSON.stringify(items),
    snapshot,
    "buildMarkers 不应改动传入的数据"
  );
});

test("过长的标题在气泡里被截断", () => {
  const { markers } = buildMarkers([
    item({ title: "在六教一层大厅捡到的黑色雨伞和一个钥匙串" })
  ]);
  const content = markers[0].callout.content;
  assert.ok(content.length <= 13, `气泡内容过长：${content}`);
  assert.ok(content.endsWith("…"), "截断后应有省略号");
});

test("短标题保持完整，不加省略号", () => {
  const { markers } = buildMarkers([item({ title: "校园卡" })]);
  assert.equal(markers[0].callout.content, "校园卡");
});

test("空列表不报错", () => {
  const { markers, mappedItems } = buildMarkers([]);
  assert.deepEqual(markers, []);
  assert.deepEqual(mappedItems, []);
});

test("有参照点时以参照点为中心", () => {
  const center = decideMapCenter(
    { latitude: 40.0034, longitude: 116.3288 },
    [item()]
  );
  assert.deepEqual(center, { latitude: 40.0034, longitude: 116.3288 });
});

test("没有参照点时落到第一个有坐标的条目，而不是校园中心", () => {
  // 这条很关键：若直接回落到校园中心，用户看到的地图可能完全
  // 看不到任何标记 —— 看起来像「功能坏了」，其实只是没开定位。
  const center = decideMapCenter(null, [
    item({ id: "no-coord", latitude: null, longitude: null }),
    item({ id: "b", latitude: 40.0022, longitude: 116.3203 })
  ]);
  assert.deepEqual(center, { latitude: 40.0022, longitude: 116.3203 });
});

test("既没有参照点也没有有效条目时才用校园中心", () => {
  const center = decideMapCenter(null, [
    item({ latitude: null, longitude: null })
  ]);
  assert.deepEqual(center, { ...CAMPUS_CENTER });
});

test("参照点本身无效时被忽略", () => {
  const center = decideMapCenter({ latitude: 0, longitude: 0 }, [item()]);
  assert.deepEqual(center, { latitude: 40.0034, longitude: 116.3288 });
});

test("默认缩放级别在合理区间（能看清一个教学区）", () => {
  // 14 太小（整个校园挤一屏）、19 太大（只剩一栋楼）。
  assert.ok(
    DEFAULT_MAP_SCALE >= 15 && DEFAULT_MAP_SCALE <= 18,
    `默认缩放 ${DEFAULT_MAP_SCALE} 不在合理区间`
  );
});

test("地图范围文案区分真实定位与字典估算", () => {
  // 这个区分必须体现在文案上：字典坐标误差可达百米，
  // 说「以你的位置为中心」会误导用户。
  assert.match(describeMapScope("user", ""), /你的位置/);
  assert.match(describeMapScope("dictionary", "六教"), /六教/);
  assert.doesNotMatch(describeMapScope("dictionary", "六教"), /你的位置/);
  assert.match(describeMapScope("none", ""), /清华园/);
});

test("dark 选项只影响气泡配色，不影响坐标", () => {
  const light = buildMarkers([item()], { dark: false });
  const dark = buildMarkers([item()], { dark: true });

  assert.equal(light.markers[0].latitude, dark.markers[0].latitude);
  assert.notEqual(
    light.markers[0].callout.bgColor,
    dark.markers[0].callout.bgColor,
    "深色模式的气泡底色应当不同"
  );
});

/* ------------------------------------------------------------------ */
/* mapNoteFor：地图说明的措辞必须与坐标的确定性一致                    */
/* ------------------------------------------------------------------ */

test("user 来源：敢说「发布者标出的位置」", () => {
  const { note, hint } = mapNoteFor("user", "六教 A 座三层");
  assert.match(note, /标出/);
  // 即便是用户亲手点的，也不能承诺绝对准确 —— 物品可能已经被挪走。
  assert.ok(hint.length > 0, "仍应有一句参考提示");
});

test("dictionary 来源：只说估算，并且必须点明偏差", () => {
  const { note, hint } = mapNoteFor("dictionary", "六教");
  assert.match(note, /估算/);
  // 不能对估算坐标说「标出的位置」——那是替发布者断言不知道的事。
  assert.ok(
    !/标出/.test(note),
    "估算来源不能说成「发布者标出」，实际：" + note
  );
  // 估算坐标误差可达百米，用户很可能照着点去找东西，必须提示偏差。
  assert.match(hint, /偏差|百米|准确/);
});

test("dictionary 来源：把具体地名写进说明，让用户知道从哪推出来的", () => {
  const withName = mapNoteFor("dictionary", "六教");
  assert.ok(
    withName.note.includes("六教"),
    "应带上原始地名，实际：" + withName.note
  );

  // 地点为空时不能渲染出「根据地名「」估算」这种空引号。
  const withoutName = mapNoteFor("dictionary", "   ");
  assert.ok(
    !withoutName.note.includes("「」"),
    "地点为空时不应出现空引号，实际：" + withoutName.note
  );
  assert.match(withoutName.note, /估算/);
});

test("unknown 来源：不知道就说不知道，不编造确定性", () => {
  for (const source of ["unknown", "none"] as const) {
    const { note, hint } = mapNoteFor(source, "六教");
    assert.ok(
      !/标出/.test(note) && !/估算/.test(note),
      `${source} 既不该说「标出」也不该说「估算」，实际：${note}`
    );
    assert.match(hint, /确认|不明确|参考/);
  }
});

test("mapNoteFor：三种来源的说明互不相同", () => {
  const notes = [
    mapNoteFor("user", "六教").note,
    mapNoteFor("dictionary", "六教").note,
    mapNoteFor("unknown", "六教").note
  ];
  assert.equal(
    new Set(notes).size,
    3,
    `三种来源应给出不同措辞，实际：${JSON.stringify(notes)}`
  );
});

// ---------------------------------------------------------------- 聚合标记

test("聚合图钉的 id 从 0 开始连续编号", () => {
  const groups = [
    cluster([item({ id: "a" }), item({ id: "b" })]),
    cluster([item({ id: "c" }), item({ id: "d" }), item({ id: "e" })])
  ];
  const markers = buildGroupMarkers(groups);
  assert.deepEqual(markers.map((marker) => marker.id), [0, 1]);
});

test("聚合图钉的数量写在图标上，并随条数变化", () => {
  /*
   * 数字是这个功能的全部意义：没有它，用户看到两个一样大的圆点，
   * 无法判断哪个值得点开。所以这里断言图标路径真的按条数分了档。
   */
  const two = buildGroupMarkers([cluster([item({ id: "a" }), item({ id: "b" })])]);
  const many = buildGroupMarkers([
    cluster(Array.from({ length: 12 }, (_, index) => item({ id: `m${index}` })))
  ]);
  assert.equal(two[0].iconPath, "/assets/cluster-2.png");
  assert.equal(many[0].iconPath, "/assets/cluster-9plus.png");
});

test("聚合图钉的坐标是簇内点的平均，且都是数字", () => {
  /*
   * 用两个纬度差 0.001 的点（约 111 米）。若实现取了「第一个成员的坐标」，
   * 结果会偏 55 米 —— 在校园地图上那是看得出来的偏移。
   */
  const near = item({ id: "a", latitude: 40.0, longitude: 116.3 });
  const far = item({ id: "b", latitude: 40.001, longitude: 116.3 });
  const markers = buildGroupMarkers([cluster([near, far])]);

  assert.equal(typeof markers[0].latitude, "number");
  assert.equal(typeof markers[0].longitude, "number");
  assert.ok(
    Math.abs(markers[0].latitude - 40.0005) < 1e-9,
    `簇坐标应取平均，实际 ${markers[0].latitude}`
  );
});

test("聚合图钉刻意不区分坐标来源", () => {
  /*
   * 一个簇里往往既有「发布者选点」又有「地名估算」。无论画成实心还是
   * 带芯，都是在替一部分成员说谎 —— 所以聚合图钉只用数量图标。
   * 这条测试防的是以后有人「顺手」把来源区分加回来。
   */
  const mixed = cluster([
    item({ id: "a", coordinateSource: "user" }),
    item({ id: "b", coordinateSource: "dictionary" })
  ]);
  const markers = buildGroupMarkers([mixed]);
  assert.match(markers[0].iconPath, /^\/assets\/cluster-/);
  assert.ok(
    !/pin-user|pin-estimate/.test(markers[0].iconPath),
    `聚合图钉不该用来源图钉，实际 ${markers[0].iconPath}`
  );
});

test("单个条目的 marker id 与聚合簇不会撞（否则点击会串到别的条目）", () => {
  /*
   * 两类 marker 共用一份数组（`<map>` 只收一个 markers），所以 id 必须
   * 能区分出「点的是单个条目还是聚合簇」。
   *
   * 这里按**最坏情况**验证：即使有 `SINGLE_MARKER_BASE` 个聚合簇
   * （实际不可能有这么多），两类 id 也不重叠。
   */
  const groups = Array.from({ length: SINGLE_MARKER_BASE }, (_, index) =>
    cluster([item({ id: `g${index}a` }), item({ id: `g${index}b` })])
  );
  const groupIds = new Set(buildGroupMarkers(groups).map((marker) => marker.id));
  const singleIds = buildSingleMarkers([item({ id: "s1" }), item({ id: "s2" })])
    .markers.map((marker) => marker.id);

  for (const id of singleIds) {
    assert.ok(!groupIds.has(id), `单个条目 id ${id} 与聚合簇撞了`);
  }
});

test("decodeMarkerId 能把自己编出来的 id 解回原样", () => {
  /*
   * 每次调用只声明一类是「有货的」，另一类给 0 —— 因为一个 id 落进哪个
   * 区间是确定的（单条从 1000 起、聚合从 0 起），不该在同一个调用里
   * 让两类都声称自己能解释它。上一版测试就写错了这一点：
   * 传 `singleCount: 8` 时，聚合 id 7 会被当成「单条的第 1007 号」，
   * 于是断言失败 —— 失败的是测试的构造，不是实现。
   */
  for (const index of [0, 1, 7]) {
    assert.deepEqual(
      decodeMarkerId(singleMarkerId(index), 0, 8),
      { kind: "single", index },
      `单条 id ${singleMarkerId(index)} 应当解回单条第 ${index} 个`
    );
    assert.deepEqual(
      decodeMarkerId(groupMarkerId(index), 8, 0),
      { kind: "group", index },
      `聚合 id ${groupMarkerId(index)} 应当解回聚合第 ${index} 个`
    );
  }
});

test("decodeMarkerId 对越界与非法 id 返回 null，而不是猜一个", () => {
  /*
   * 猜一个（比如夹到 0）会让用户点了空白处却弹出第一条的详情 ——
   * 那比什么都不做更让人困惑。所以宁可返回 null 让调用方直接忽略。
   */
  assert.equal(decodeMarkerId(singleMarkerId(5), 3, 2), null, "单个条目越界");
  assert.equal(decodeMarkerId(groupMarkerId(3), 3, 2), null, "聚合簇越界");
  assert.equal(decodeMarkerId(-1, 3, 2), null, "负数");
  assert.equal(decodeMarkerId(Number.NaN, 3, 2), null, "NaN");
  assert.equal(decodeMarkerId(3.5, 3, 2), null, "聚合簇区间里的非整数");
});

test("buildSingleMarkers 保留单条图钉的来源区分与选中态", () => {
  const user = item({ id: "u", coordinateSource: "user" });
  const estimate = item({ id: "e", coordinateSource: "dictionary" });

  const plain = buildSingleMarkers([user, estimate]).markers;
  assert.equal(plain[0].iconPath, "/assets/pin-user.png");
  assert.equal(plain[1].iconPath, "/assets/pin-estimate.png");

  // 选中态只影响被选中的那一个，且换成更大的深色图钉。
  const active = buildSingleMarkers([user, estimate], { activeIndex: 1 }).markers;
  assert.equal(active[0].iconPath, "/assets/pin-user.png");
  assert.equal(active[1].iconPath, "/assets/pin-estimate-active.png");
  assert.ok(active[1].width > plain[1].width, "选中态应当更大");
});
