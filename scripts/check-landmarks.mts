/**
 * 地名字典覆盖率体检。
 *
 * ## 为什么需要这个脚本
 *
 * 线上第一次部署时，启动日志报「坐标回填：补上 0 条，仍有 3 条未能匹配到地点」。
 * 一查才发现校园字典只有 **27 个地点，一个校门都没有** ——
 * 东门、西门、南门、日晷、水木清华、综合体育馆、游泳馆、观畴园、经管学院……
 * 这些天天被写出来的地方全都匹配不上，坐标只能留空，地图上就是没有图钉。
 *
 * 单元测试守的是「已知地点要解析对」，但**发现不了「字典缺了哪些」** ——
 * 那需要把大批真实写法铺一遍。这个脚本就是干这个的。
 *
 * 用法：node --import tsx scripts/check-landmarks.mts
 * 退出码：有意料之外的未命中或误匹配时为 1，否则 0。
 */
import { CAMPUS_LANDMARKS, resolveLocationInput } from "../apps/api/src/landmarks.js";

/**
 * 清华校园里真实会被写出来的地点文字，以及**期望**落到哪。
 *
 * `null` 表示「不应该解析出任何地点」：真正的方位/杂物词，
 * 或者校园外的地点。它们如果解析成功，就是把用户指到错误的地方——
 * 比解析不出来更糟，所以也要被这个脚本抓住。
 */
interface Expectation {
  text: string;
  /** 期望的标准名；`null` 表示期望「解析不出来」。 */
  expect: string | null;
}

const EXPECTATIONS: Expectation[] = [
  // ── 用户实际提过的 ──
  { text: "图书馆南门伞架", expect: "图书馆" },
  { text: "西操", expect: "西大操场" },

  // ── 校门（此前一个都没有，最高频的写法之一）──
  { text: "东门", expect: "东门" },
  { text: "西门", expect: "西门" },
  { text: "南门", expect: "南门" },
  { text: "北门", expect: "北门" },
  { text: "东南门", expect: "东南门" },
  { text: "东北门", expect: "东北门" },

  // ── 图书馆一带（互相包含，最容易串）──
  { text: "图书馆", expect: "图书馆" },
  { text: "图书馆北馆", expect: "图书馆北馆" },
  { text: "老图书馆", expect: "图书馆" },
  { text: "李文正馆", expect: "李文正馆" },
  { text: "图书馆门口", expect: "图书馆" },
  { text: "图书馆一楼大厅", expect: "图书馆" },

  // ── 教学楼（数字必须精确相等：一教 ≠ 十一教）──
  { text: "六教", expect: "六教" },
  { text: "六教A座", expect: "六教" },
  { text: "6号楼", expect: "六教" },
  { text: "三教", expect: "三教" },
  { text: "三教楼下", expect: "三教" },
  { text: "二教204", expect: "二教" },
  { text: "十一教", expect: "十一教" },
  { text: "十九教", expect: "十九教" },
  { text: "六教B座门口", expect: "六教" },

  // ── 食堂（楼层表达必须落在食堂，不能变成教学楼）──
  { text: "紫荆食堂二楼", expect: "紫荆园食堂" },
  { text: "紫荆园食堂", expect: "紫荆园食堂" },
  { text: "桃李园", expect: "桃李园" },
  { text: "听涛园", expect: "听涛园" },
  { text: "观畴园", expect: "观畴园" },
  { text: "清芬园", expect: "清芬园" },
  { text: "丁香园", expect: "丁香园" },
  { text: "芝兰园", expect: "芝兰园" },
  { text: "玉树园", expect: "玉树园" },
  { text: "东区食堂", expect: "东区食堂" },
  { text: "西区食堂", expect: "西区食堂" },

  // ── 体育场馆 ──
  { text: "东操", expect: "东大操场" },
  { text: "西大操场", expect: "西大操场" },
  { text: "紫荆操场", expect: "紫荆操场" },
  { text: "综合体育馆", expect: "综合体育馆" },
  { text: "西体育馆", expect: "西体育馆" },
  { text: "游泳馆", expect: "游泳馆" },

  // ── 宿舍 ──
  { text: "紫荆公寓", expect: "紫荆公寓" },
  { text: "紫荆公寓12号楼", expect: "紫荆公寓" },
  // 「紫荆学生公寓19号楼」与「学生公寓19号楼」只差一个归属词，结果相反：
  // 带「紫荆」的在紫荆公寓区，不带的才是北门东侧那栋独立的 19宿舍楼
  { text: "紫荆学生公寓19号楼", expect: "紫荆公寓" },
  // 线上回填报的第三条未匹配地点：独立的一栋楼，不能塞进任何宿舍区
  { text: "19宿舍楼", expect: "19宿舍楼" },
  { text: "清华大学19号宿舍楼", expect: "19宿舍楼" },
  { text: "学生公寓19号楼", expect: "19宿舍楼" },
  { text: "南区宿舍", expect: "南区宿舍" },
  { text: "北区宿舍", expect: "北区宿舍" },
  { text: "留学生公寓", expect: "留学生公寓" },

  // ── 老区地标 ──
  { text: "二校门", expect: "二校门" },
  { text: "大礼堂", expect: "大礼堂" },
  { text: "日晷", expect: "日晷" },
  { text: "水木清华", expect: "水木清华" },
  { text: "荷塘", expect: "近春园" },
  { text: "工字厅", expect: "工字厅" },
  { text: "清华学堂", expect: "清华学堂" },

  // ── 院系与场馆 ──
  { text: "主楼", expect: "主楼" },
  { text: "艺术博物馆", expect: "艺术博物馆" },
  { text: "经管学院", expect: "经管学院" },
  { text: "建筑馆", expect: "建筑馆" },
  { text: "罗姆楼", expect: "罗姆楼" },
  { text: "李兆基科技大楼", expect: "李兆基科技大楼" },
  { text: "环境楼", expect: "环境楼" },
  { text: "生物馆", expect: "生物馆" },

  // ── 不该解析出地点的（防「猜一个错位置」）──
  { text: "伞架", expect: null },
  { text: "快递柜", expect: null },
  { text: "长椅", expect: null },
  { text: "垃圾桶", expect: null },
  { text: "教学楼", expect: null },
  { text: "五道口购物中心", expect: null },
  { text: "中关村地铁站", expect: null },
  { text: "北京大学图书馆", expect: null }
];

const failures: string[] = [];
let hit = 0;

console.log("");
for (const { text, expect } of EXPECTATIONS) {
  const resolved = resolveLocationInput(text);
  const actual = resolved?.landmarkName ?? null;

  if (actual === expect) {
    hit += 1;
    console.log(`  ✓ ${text.padEnd(16, "　")} → ${actual ?? "（不解析）"}`);
    continue;
  }

  const detail =
    expect === null
      ? `不该解析出地点，却落到了「${actual}」`
      : actual === null
        ? `应当解析到「${expect}」，却什么都没匹配上`
        : `应当解析到「${expect}」，却落到了「${actual}」`;
  failures.push(`  ✗ ${text.padEnd(16, "　")} ${detail}`);
  console.log(`  ✗ ${text.padEnd(16, "　")} ${detail}`);
}

console.log("");
if (failures.length > 0) {
  console.error(`地名体检未通过：${failures.length} 项`);
  for (const line of failures) console.error(line);
  console.error(
    "\n未命中说明字典缺地点（加进 CAMPUS_LANDMARKS）；" +
      "误匹配说明归一化或打分把地点认错了（比未命中更严重）。"
  );
  process.exit(1);
}

console.log(
  `地名体检通过：${hit}/${EXPECTATIONS.length} 项，字典共 ${CAMPUS_LANDMARKS.length} 个地点。`
);
console.log("");
