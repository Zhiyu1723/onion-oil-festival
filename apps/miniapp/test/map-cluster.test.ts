import { strict as assert } from "node:assert";
import test from "node:test";

import {
  CLUSTER_CELL_RATIO,
  clusterCellMeters,
  clusterIconPath,
  clusterItems,
  splitClusters,
  type ClusterViewport
} from "../miniprogram/utils/map-cluster";
import type { ItemSummary } from "../miniprogram/types";

/** 校园里两个参考点，用来构造有意义的坐标差。 */
const ERXIAOMEN = { latitude: 40.0034, longitude: 116.3174 };
const ZIJING = { latitude: 40.0069, longitude: 116.3258 };

const METERS_PER_LATITUDE_DEGREE = 111_320;

/**
 * 视野的宽度（米）。
 *
 * 取 350 而不是 1500：小于半个校园，所以「两个相距 600 米的点」
 * 才会分开成两簇 —— 测试里需要这种「明显不相邻」的对照。
 * 格子 = 350 × 0.1 = 35 米。
 */
const VIEWPORT_SPAN_METERS = 350;

/**
 * 同格的点之间允许的最大间距。
 *
 * 半格 = 17.5 米。取 12 米留足余量：这种间距的两点要跨格，
 * 前提是格线正好落在它们之间，而**起点离格线的距离必须小于 12 米**。
 * 起点的容差本身是随机的，所以测试不能依赖边界，只能依赖几何必然性
 * 和「坐标完全相同必然同格」这类无条件成立的性质。
 */
const SAME_CELL_SPAN_METERS = 12;
/** 明显跨格（≥ 半格）的间距，用于对照组。 */
const CROSS_CELL_SPAN_METERS = 20;

/** 在给定点的北边 `meters` 米处取一个坐标。 */
function northOf(
  point: { latitude: number; longitude: number },
  meters: number
): { latitude: number; longitude: number } {
  return {
    latitude: point.latitude + meters / METERS_PER_LATITUDE_DEGREE,
    longitude: point.longitude
  };
}

/** 在给定点的东边 `meters` 米处取一个坐标（按 40°N 折算经度）。 */
function eastOf(
  point: { latitude: number; longitude: number },
  meters: number
): { latitude: number; longitude: number } {
  const lonScale = Math.cos((point.latitude * Math.PI) / 180);
  return {
    latitude: point.latitude,
    longitude: point.longitude + meters / (METERS_PER_LATITUDE_DEGREE * lonScale)
  };
}

function item(
  id: number,
  coordinate: { latitude: number; longitude: number } | null,
  overrides: Partial<ItemSummary> = {}
): ItemSummary {
  return {
    id,
    title: `条目 ${id}`,
    type: "lost",
    status: "open",
    createdAt: "2026-01-01T00:00:00.000Z",
    latitude: coordinate ? coordinate.latitude : null,
    longitude: coordinate ? coordinate.longitude : null,
    location: "校园里",
    coordinateSource: "user",
    ...overrides
  } as ItemSummary;
}

/** 一个视野：以某点为中心、宽高各 `spanMeters` 米。 */
function viewportAround(
  center: { latitude: number; longitude: number },
  spanMeters: number
): ClusterViewport {
  const half = spanMeters / 2;
  return {
    southwest: {
      latitude: northOf(center, -half).latitude,
      longitude: eastOf(center, -half).longitude
    },
    northeast: {
      latitude: northOf(center, half).latitude,
      longitude: eastOf(center, half).longitude
    }
  };
}

/** 测试里最常用的格子大小（350 米视野 → 35 米格子）。 */
const CELL = clusterCellMeters(viewportAround(ERXIAOMEN, VIEWPORT_SPAN_METERS));

/** 把两个点聚一下，看它们是否落在同一簇。 */
function sameCluster(
  points: Array<{ latitude: number; longitude: number }>,
  cellMeters: number
): boolean {
  const clusters = clusterItems(
    points.map((point, index) => item(index + 1, point)),
    cellMeters
  );
  return clusters.length === 1;
}

test("聚合格子取视野宽度的一个固定比例", () => {
  const cell = clusterCellMeters(viewportAround(ERXIAOMEN, 400));
  // 视野宽 400m、比例 0.10 → 40m。允许几米的浮点误差。
  assert.ok(
    Math.abs(cell - 400 * CLUSTER_CELL_RATIO) < 1,
    `格子应约为 ${400 * CLUSTER_CELL_RATIO} 米，实际 ${cell}`
  );
});

test("格子大小随视野线性变化（缩放越大格子越小）", () => {
  const wide = clusterCellMeters(viewportAround(ERXIAOMEN, 400));
  const close = clusterCellMeters(viewportAround(ERXIAOMEN, 100));
  assert.ok(wide > close, "视野越大，格子应当越大");
  // 视野缩到 1/4，格子也应当缩到 1/4。
  assert.ok(
    Math.abs(wide / close - 4) < 0.05,
    `宽窄比应为 4 倍，实际 ${wide / close}`
  );
});

test("经度方向按纬度折算：格子不会因为北京在北纬 40° 而算宽", () => {
  /*
   * 一个「经度跨度 = 纬度跨度」的视野在 40°N 对应的实际东西距离
   * 只有南北的 cos(40°) ≈ 0.766。如果代码不折算经度，
   * 格子会按经度跨度算得偏大 30%。
   */
  const square: ClusterViewport = {
    southwest: { latitude: 40.0, longitude: 116.3 },
    northeast: { latitude: 40.0 + 0.002, longitude: 116.3 + 0.002 }
  };
  const cell = clusterCellMeters(square);
  const expected =
    0.002 *
    METERS_PER_LATITUDE_DEGREE *
    Math.cos((40.001 * Math.PI) / 180) *
    CLUSTER_CELL_RATIO;
  assert.ok(
    Math.abs(cell - expected) < 0.5,
    `折算后格子应约 ${expected.toFixed(1)} 米，实际 ${cell}`
  );

  // 反面：不折算的话格子会比现在大 30% 左右。
  const unfolded = 0.002 * METERS_PER_LATITUDE_DEGREE * CLUSTER_CELL_RATIO;
  assert.ok(cell < unfolded * 0.85, "应当明显小于不折算的版本");
});

test("退化视野（跨度为 0 或非有限）不返回负数或 NaN", () => {
  for (const viewport of [
    {
      southwest: { latitude: 40.0, longitude: 116.3 },
      northeast: { latitude: 40.0, longitude: 116.3 }
    },
    {
      southwest: { latitude: Number.NaN, longitude: 116.3 },
      northeast: { latitude: 40.0, longitude: 116.3 }
    },
    {
      southwest: { latitude: 40.0, longitude: 116.3 },
      northeast: { latitude: 40.0, longitude: Number.POSITIVE_INFINITY }
    }
  ]) {
    const cell = clusterCellMeters(viewport);
    assert.ok(
      Number.isFinite(cell) && cell >= 0,
      `退化视野应得到有限且非负的格子，实际 ${cell}`
    );
  }
});

test("坐标完全相同的点必然合并（最常见的重叠情形）", () => {
  /*
   * 这是实际数据里最常出现的重叠：同一个人在同一地点报了多条，
   * 或者好几条都从同一个地名词典条目推出来的坐标。
   *
   * 用「完全相同」而不是「相距几米」做判据，是因为它**无条件成立** ——
   * 不需要假设格线落在哪里。而「相距 5 米的两个点」在格线正好穿过
   * 它们之间时确实会分开（格子是 35 米，格线位置是随机的），
   * 那不是 bug，是网格聚合的固有性质，不适合拿来做断言。
   */
  const clusters = clusterItems(
    [
      item(1, ZIJING),
      item(2, ZIJING),
      item(3, ZIJING),
      item(4, northOf(ZIJING, 600))
    ],
    CELL
  );
  assert.equal(clusters.length, 2, "三个重合点应当合成一簇，远处另成一簇");
  assert.equal(clusters[0].items.length, 3);
  assert.equal(clusters[1].items.length, 1);
});

test("网格聚合会把「相邻但跨格」的点分开，且分开也不丢点", () => {
  /*
   * ## 为什么把一条「会分开」的行为写成测试
   *
   * 网格聚合相对「按距离合并」的代价就是这个：格线正好落在两个
   * 近点之间时，它们会落到相邻两格、不合并。
   *
   * 试过消除它，两条路都不行：
   *   - 把格子调大 → 整个教学区被合成一个点，用户要多点一次才知道
   *     分散在哪几栋楼里；
   *   - 合并相邻格（链式合并）→ 一条街上等距排开的点会被串成一长串，
   *     最终整个校园剩一个点，比分开更糟。
   *
   * 所以接受它，并在测试里把这个代价**写清楚** —— 免得以后有人
   * 看到「相隔 5 米的两个点没合并」当成 bug，去改坏这个平衡。
   *
   * ## 为什么用扫描而不是挑一组坐标
   *
   * 格线落在哪里是固定的、但我看不见，所以「挑一组坐标然后断言它分开」
   * 等于赌那组坐标正好跨线 —— 换个位置描述方式（比如从别的基准点出发）
   * 结论就反过来，测试会莫名其妙地红。这里改成沿纬度扫一整格，
   * 把两种结果都覆盖到：既验证「分开确实会发生」，
   * 也验证「无论分开还是合并，一个点都不会丢」。
   */
  const base = northOf(ERXIAOMEN, 20);
  const step = 10;
  let splitCount = 0;

  for (let offset = 0; offset < CELL; offset += 2) {
    const start = northOf(base, offset);
    const end = northOf(start, step);
    const merged = sameCluster([start, end], CELL);
    if (!merged) {
      splitCount += 1;
    }

    // 无论合并还是分开，两个点都必须完整保留。
    const clusters = clusterItems([item(1, start), item(2, end)], CELL);
    const ids = clusters
      .flatMap((cluster) => cluster.items.map((entry) => entry.id))
      .sort((a, b) => a - b);
    assert.deepEqual(ids, [1, 2], `起点偏移 ${offset} 米时丢了点`);
  }

  assert.ok(
    splitCount > 0,
    "扫过一整格都没出现跨格分离 —— 说明格子大小或扫描范围写错了"
  );
  assert.ok(
    splitCount < CELL / 2,
    `跨格分离出现了 ${splitCount} 次，比例过高 —— 聚合几乎不起作用`
  );
});

test("格子缩小到小于点间距时，点会散开", () => {
  /*
   * 这条防的是「格子算错、恒等于常量」：如果实现里格子被写死或算成 0，
   * 缩小格子就不会有任何效果。这里格子取 20 米、点间距 20 米，
   * 相邻两点必然跨格。
   */
  const points = [0, CROSS_CELL_SPAN_METERS, 2 * CROSS_CELL_SPAN_METERS].map(
    (meters) => northOf(ERXIAOMEN, meters)
  );
  const items = points.map((point, index) => item(index + 1, point));

  const coarse = clusterItems(items, 1000);
  assert.equal(coarse.length, 1, "格子远大于间距时应当合成一簇");

  const fine = clusterItems(items, CROSS_CELL_SPAN_METERS);
  assert.ok(
    fine.length > coarse.length,
    `格子缩小后簇应当变多，实际 ${coarse.length} → ${fine.length}`
  );
});

test("每个有坐标的条目恰好出现在一个簇里（不重不漏）", () => {
  const points = [
    northOf(ERXIAOMEN, 0),
    northOf(ERXIAOMEN, 8),
    northOf(ERXIAOMEN, 40),
    northOf(ERXIAOMEN, 300),
    eastOf(ERXIAOMEN, 500)
  ];
  const items = points.map((point, index) => item(index + 1, point));
  const clusters = clusterItems(items, CELL);

  const ids = clusters.flatMap((cluster) => cluster.items.map((entry) => entry.id));
  assert.equal(ids.length, points.length, "簇内条目总数应当等于有坐标的条目数");
  assert.equal(new Set(ids).size, points.length, "同一个条目不应当出现在两个簇里");
  for (const entry of items) {
    assert.ok(ids.includes(entry.id), `条目 ${entry.id} 应当出现在某个簇里`);
  }
});

test("没有坐标的条目被跳过，也不会把别的点带偏", () => {
  const clusters = clusterItems(
    [item(1, ZIJING), item(2, null), item(3, ZIJING)],
    CELL
  );
  const ids = clusters.flatMap((cluster) => cluster.items.map((entry) => entry.id));
  assert.ok(!ids.includes(2), "没有坐标的条目不该进簇");
  assert.equal(clusters.length, 1, "两个重合的有效点仍然应当合并");
});

test("一条坐标都没有时返回空列表，而不是一个空簇", () => {
  const clusters = clusterItems([item(1, null), item(2, null)], 40);
  assert.deepEqual(clusters, []);
});

test("(0,0) 不被当成有效坐标", () => {
  /*
   * 与地图标记保持一致的口径：纬度经度都是 0（几内亚湾）在本项目里
   * 只可能是「没填」而不是「真的丢在那儿」。若把它算进来，
   * 它会与其它点合成一个跨越半个地球的簇。
   */
  const clusters = clusterItems(
    [item(1, { latitude: 0, longitude: 0 }), item(2, ERXIAOMEN)],
    40
  );
  assert.equal(clusters.length, 1, "只应剩下二校门那一个有效点");
  assert.equal(clusters[0].items[0].id, 2);
});

test("拿不到视野（格子为 0）时所有点合并成一簇，而不是各自为战", () => {
  /*
   * 这是刻意的降级方向：合成一簇虽然粒度粗，但「这里有 14 条」
   * 是有信息量的；而 14 个完全重叠的图钉看起来只有 1 个，
   * 用户会以为另外 13 条没标位置 —— 那才是真正误导。
   */
  const clusters = clusterItems([item(1, ERXIAOMEN), item(2, ZIJING)], 0);
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].items.length, 2);
});

test("非有限的格子不崩，且不返回空结果", () => {
  for (const cell of [Number.NaN, Number.POSITIVE_INFINITY]) {
    const clusters = clusterItems([item(1, ERXIAOMEN), item(2, ZIJING)], cell);
    const ids = clusters.flatMap((cluster) => cluster.items.map((entry) => entry.id));
    assert.equal(ids.length, 2, `格子为 ${cell} 时两个点都应当被保留`);
  }
});

test("簇的坐标是成员的平均，不是第一个成员", () => {
  const points = [ZIJING, northOf(ZIJING, SAME_CELL_SPAN_METERS)];
  const clusters = clusterItems(
    points.map((point, index) => item(index + 1, point)),
    CELL
  );
  assert.equal(clusters.length, 1, "构造前提：两个点应当在同一簇");

  const expected = (points[0].latitude + points[1].latitude) / 2;
  assert.ok(
    Math.abs(clusters[0].latitude - expected) < 1e-9,
    "簇中心应当落在两个点的中间"
  );
  // 反面：如果实现取了「第一个成员」，这里会差 6 米（半个跨度）。
  assert.ok(
    Math.abs(clusters[0].latitude - points[0].latitude) > 1e-6,
    "簇中心不应当等于第一个成员的坐标"
  );
});

test("聚合结果与输入顺序无关（同样的点总落在同样的簇里）", () => {
  /*
   * 这条很重要：用户拖动地图或切筛选之后，同一批点会重新算一次。
   * 如果结果依赖输入顺序，图钉会莫名其妙地换位置或换数量，
   * 看起来像在闪。
   */
  const items = [
    item(1, ZIJING),
    item(2, northOf(ZIJING, 30)),
    item(3, northOf(ZIJING, 60)),
    item(4, eastOf(ZIJING, 200))
  ];

  const partition = (list: ItemSummary[]) =>
    clusterItems(list, CELL)
      .map((cluster) =>
        cluster.items
          .map((entry) => entry.id)
          .sort((a, b) => a - b)
          .join(",")
      )
      .sort();

  assert.deepEqual(
    partition(items),
    partition([...items].reverse()),
    "打乱输入顺序不应当改变聚合结果"
  );
});

test("同一批点连续算两次结果完全相同（聚合是确定性的）", () => {
  const items = [
    item(1, ZIJING),
    item(2, northOf(ZIJING, 10)),
    item(3, northOf(ZIJING, 25)),
    item(4, eastOf(ZIJING, 40))
  ];
  const first = clusterItems(items, CELL);
  const second = clusterItems(items, CELL);
  assert.deepEqual(
    first.map((cluster) => cluster.items.map((entry) => entry.id)),
    second.map((cluster) => cluster.items.map((entry) => entry.id)),
    "同样的输入、同样的格子，两次结果必须一致"
  );
});

test("簇的坐标落在成员坐标的包围盒内", () => {
  const points = [ZIJING, northOf(ZIJING, 8), eastOf(ZIJING, 6)];
  const clusters = clusterItems(
    points.map((point, index) => item(index + 1, point)),
    CELL
  );
  assert.equal(clusters.length, 1, "构造前提：三个点应当在同一簇");

  const lats = points.map((point) => point.latitude);
  const lons = points.map((point) => point.longitude);
  const cluster = clusters[0];
  assert.ok(cluster.latitude >= Math.min(...lats) - 1e-9);
  assert.ok(cluster.latitude <= Math.max(...lats) + 1e-9);
  assert.ok(cluster.longitude >= Math.min(...lons) - 1e-9);
  assert.ok(cluster.longitude <= Math.max(...lons) + 1e-9);
});

test("簇 id 从 0 开始且不重复（marker id 要能回查）", () => {
  const items = [
    item(1, ZIJING),
    item(2, northOf(ZIJING, 300)),
    item(3, northOf(ZIJING, 600)),
    item(4, eastOf(ZIJING, 900))
  ];
  const clusters = clusterItems(items, CELL);
  const ids = clusters.map((cluster) => cluster.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b), "id 应当递增");
  assert.equal(new Set(ids).size, ids.length, "id 不应重复");
  assert.equal(ids[0], 0, "第一个簇的 id 应当是 0");
});

test("不修改传入的数组与条目对象", () => {
  const items = [item(1, ZIJING), item(2, northOf(ZIJING, 10))];
  const before = JSON.stringify(items);
  clusterItems(items, CELL);
  assert.equal(JSON.stringify(items), before, "输入不应当被就地修改");
});

test("splitClusters 把单个成员与多成员分开，且不丢项", () => {
  const items = [
    // 两个重合点 → 一簇
    item(1, ZIJING),
    item(2, ZIJING),
    // 远处一点 → 单独一簇
    item(3, northOf(ZIJING, 600))
  ];
  const clusters = clusterItems(items, CELL);
  assert.equal(clusters.length, 2, "构造前提：应当有两个簇");

  const { singles, groups } = splitClusters(clusters);
  assert.equal(singles.length, 1, "应当有一个单独的簇");
  assert.equal(singles[0].items.length, 1);
  assert.equal(groups.length, 1, "应当有一个多成员的簇");
  assert.equal(groups[0].items.length, 2);
  assert.equal(
    singles.length + groups.length,
    clusters.length,
    "分完之后簇的总数应当不变"
  );
});

test("clusterIconPath：2~9 用准确数字，10 以上用 9+", () => {
  assert.equal(clusterIconPath(2), "/assets/cluster-2.png");
  assert.equal(clusterIconPath(9), "/assets/cluster-9.png");
  assert.equal(clusterIconPath(10), "/assets/cluster-9plus.png");
  assert.equal(clusterIconPath(999), "/assets/cluster-9plus.png");
});

test("clusterIconPath：越界的数量夹到 2，不会指向不存在的文件", () => {
  // 传 0 或 1 说明调用方本该走普通图钉；返回 `cluster-0.png`
  // 会让这个图钉静默消失（`<map>` 加载不到图标时不报错）。
  for (const count of [0, 1, -5, 1.5]) {
    const path = clusterIconPath(count);
    assert.ok(
      path === "/assets/cluster-2.png" || path === "/assets/cluster-9plus.png",
      `数量 ${count} 应当夹到 2，实际给了 ${path}`
    );
  }
});

test("图钉数量的档位与生成的资源文件一一对应", () => {
  /*
   * 防的是「改了上限却没重新生成图片」：如果这里列的档位与
   * scripts/gen-map-pins.py 里生成的档位不一致，真机上会出现
   * 加载不到图标的聚合点 —— 而 `<map>` 对加载失败的图标是静默的，
   * 那个点会直接消失。
   */
  const expected = [
    "/assets/cluster-2.png",
    "/assets/cluster-3.png",
    "/assets/cluster-4.png",
    "/assets/cluster-5.png",
    "/assets/cluster-6.png",
    "/assets/cluster-7.png",
    "/assets/cluster-8.png",
    "/assets/cluster-9.png",
    "/assets/cluster-9plus.png"
  ];
  assert.deepEqual([2, 3, 4, 5, 6, 7, 8, 9, 10].map(clusterIconPath), expected);
});
