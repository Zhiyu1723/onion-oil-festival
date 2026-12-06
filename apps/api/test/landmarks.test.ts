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

/**
 * 真实的地点写法必须匹配到**指定的那个**地点。
 *
 * ## 为什么逐条钉死目标地名，而不是只断言「匹配到了」
 *
 * 只要求 `resolveLandmark` 非空的话，「东区食堂」匹配到「西区食堂」也会通过，
 * 而那是把用户指到校园另一头 —— 比匹配不到更糟。所以每条都写明期望的 id。
 *
 * ## 这组用例的来历
 *
 * 「图书馆南门伞架」曾经整条匹配不到，坐标落 NULL，地图上一条都没有。
 * 根因是方向规则：归一后含方向字「南」，于是要求候选也含「南」，
 * 而唯一含「南」的候选是**另一栋建筑**「图书馆南馆」，二元组相似度只有
 * 0.43，低于阈值 → 判定不匹配。附带发现「西操」压根不在字典里。
 *
 * 修法是：打分前先摘掉**结尾**的杂物词与入口词
 * （「图书馆南门伞架」→「图书馆南门」→「图书馆」）。
 * 摘的是**结尾**的「南**门**」，不是任意「南」——
 * 所以「图书馆北馆」照旧是另一栋楼，「图书馆北」照旧落到北馆。
 */
test("真实地点写法匹配到指定的地点（含「南门伞架」这类带方位后缀的写法）", () => {
  const cases: Array<[string, string]> = [
    // 带上「哪栋楼的哪个门、放在哪个家具上」——这是用户最自然的写法
    ["图书馆南门伞架", "tushuguan"],
    ["图书馆南门", "tushuguan"],
    ["图书馆二层", "tushuguan"],
    ["六教快递柜", "liujiao"],
    ["三教门口", "sanjiao"],
    ["紫荆公寓楼下", "zijinggongyu"],
    // 「西操」此前不在字典里，得分为 0
    ["西操", "xicaochang"],
    ["西大操场", "xicaochang"],
    ["紫操", "zijingcaochang"],
    // 这些是既有的正确行为，一起钉住，防止新规则把它们搞坏
    ["图书馆北馆", "tushuguanbeiguan"],
    ["图书馆", "tushuguan"],
    ["东区食堂一层", "dongqushitang"],
    ["西区食堂", "xiqushitang"],
    ["二校门", "erxiaomen"],
    // 注意 id 是 daxuetang（历史上的拼写），不是 dalitang。
    ["大礼堂前面", "daxuetang"],
    ["主楼广场", "zhulou"],
    ["紫荆公寓 12 号楼", "zijinggongyu"]
  ];

  for (const [input, expectedId] of cases) {
    const resolved = resolveLandmark(input);
    assert.ok(resolved, `「${input}」应当能解析`);
    assert.equal(
      resolved.landmark.id,
      expectedId,
      `「${input}」应当解析到 ${expectedId}，实际是 ${resolved.landmark.id}`
    );
  }
});

test("摘掉方位后缀不能把「东区食堂」串到「西区食堂」", () => {
  /*
   * 这是新规则最大的风险点。
   *
   * 「图书馆南门」要能落到「图书馆」，就必须对方向字放宽 —— 而一旦放宽过头，
   * 「东区食堂」就会匹配上「西区食堂」（两者只差一个方向字）。
   *
   * 区别在于**位置**：入口/杂物词在结尾（「图书馆南门」的「南门」在末尾），
   * 而「东区食堂」的「东」在词首，摘不到。所以两边必须分得清。
   */
  const east = resolveLandmark("东区食堂");
  const west = resolveLandmark("西区食堂");
  assert.ok(east && west);
  assert.notEqual(east.landmark.id, west.landmark.id);

  // 反向也要挡住：写「西区食堂」不能落到东区。
  assert.equal(resolveLandmark("西区食堂")?.landmark.id, "xiqushitang");
  assert.equal(resolveLandmark("东区食堂")?.landmark.id, "dongqushitang");
});

test("只有杂物词、摘完什么都不剩的输入仍然不匹配", () => {
  /*
   * 摘词有个退化陷阱：若允许把整个输入摘空，「伞架」就会变成空串，
   * 而空串与任何候选都满足 `includes`，于是匹配到第一个地名 ——
   * 用户没说是哪儿，系统替他挑了一个。
   *
   * 所以摘词时要求留下非空词干。这条测试守住它。
   *
   * 注意**不要**把「南门」「东门」这类词放进来：它们是清华真实存在的校门，
   * 现在字典里有条目，正确的行为是解析到那扇门（见下面那条测试）。
   * 这里放的是真正的方位/杂物词，它们指不出任何具体地点。
   */
  for (const text of ["伞架", "快递柜", "长椅", "垃圾桶", "东边", "西侧"]) {
    assert.equal(
      resolveLandmark(text),
      null,
      `「${text}」只是个物件/方位词，不该解析成某个地点`
    );
  }
});

test("清华的校门是真实地点，能解析到各自的门", () => {
  /*
   * 此前字典里一个校门都没有，「东门」「西门」这些最高频的写法
   * 全部匹配不上 —— 线上部署回填时 3 条信息因此没有坐标。
   *
   * 这条测试同时守住「不互相串门」：六个门必须落到六个不同的地点差，
   * 否则「东门」被解析成「东北门」会把用户指到校园另一头。
   */
  const gates: Array<[string, string]> = [
    ["东门", "dongmen"],
    ["西门", "ximen"],
    ["南门", "nanmen"],
    ["北门", "beimen"],
    ["东南门", "dongnanmen"],
    ["东北门", "dongbeimen"]
  ];
  const seen = new Set<string>();
  for (const [text, id] of gates) {
    const resolved = resolveLandmark(text);
    assert.equal(resolved?.landmark.id, id, `「${text}」应解析到 ${id}`);
    assert.ok(!seen.has(resolved!.landmark.id), `「${text}」与其他门串了`);
    seen.add(resolved!.landmark.id);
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

test("楼层表达不算楼栋：紫荆食堂二楼不能变成二教", () => {
  /*
   * 这是一条**真实发生过的错**，不是假想的边界情况。
   *
   * `normalizePlaceText` 曾经无差别地把「楼」换成「教」，于是：
   *
   *   紫荆食堂二楼 →（中文数字转换）→ 紫荆食堂2楼 →（楼→教）→ 紫荆食堂2教
   *
   * 结果「紫荆食堂二楼」被判成「二教」：用户在紫荆公寓附近丢了伞，
   * 地图却把他指到校园正中间的二教。**指错地方比指不出来严重得多。**
   *
   * 「二楼」说的是第几层，不是「二号楼」。所以楼层必须在统一后缀之前剥掉。
   */
  assert.equal(resolveLandmark("紫荆食堂二楼")?.landmark.id, "zijingyuanshitang");
  assert.equal(resolveLandmark("紫荆园二层")?.landmark.id, "zijingyuanshitang");
  assert.equal(resolveLandmark("图书馆一楼大厅")?.landmark.id, "tushuguan");
  assert.equal(resolveLandmark("三教楼下")?.landmark.id, "sanjiao");

  /*
   * 直接钉住**成因**，而不只是最终结果。
   *
   * 只断言「解析到紫荆园食堂」的话，将来有人重新引入无差别的「楼→教」替换，
   * 测试可能因为别的原因仍然碰巧通过（比如又给二教加了什么别名）。
   * 这里直接断言归一化输出里**不能出现「2教」**：
   * 那正是「紫荆食堂二楼」被当成「二教」的那一刻。
   */
  assert.ok(
    !normalizePlaceText("紫荆食堂二楼").includes("2教"),
    "楼层「二楼」不该被归一成楼栋「2教」"
  );
  assert.equal(normalizePlaceText("紫荆食堂二楼"), "紫荆食堂");
  assert.equal(normalizePlaceText("图书馆一楼大厅"), "图书馆大厅");

  // 楼层剥离之后不能顺手把「教」也吃掉：这些仍要落到各自的教学楼。
  assert.equal(resolveLandmark("六教A座三层")?.landmark.id, "liujiao");
  assert.equal(resolveLandmark("二教204")?.landmark.id, "erjiao");

  /*
   * 反向：两位数字的「12号楼」是**楼栋**，不是 12 层。
   * 如果楼层规则写成不限位数的 \d，它会被剥成空串，两条都解析不出来。
   */
  assert.equal(resolveLandmark("紫荆公寓12号楼")?.landmark.id, "zijinggongyu");
});

test("补齐的常见地点确实都能解析", () => {
  /*
   * 线上部署后回填日志报「补上 0 条，仍有 3 条未能匹配到地点」，
   * 一查才发现字典只有 27 个地点，**一个校门都没有**，
   * 东门/西门/南门、日晷、水木清华、综合体育馆、游泳馆、
   * 经管学院、观畴园…… 这些天天被写出来的地方全都不认识。
   *
   * 这条测试列的是「最高频却被漏掉」的那批。加地点时可以继续往里加，
   * 但**不要为了让它变绿而删掉条目** —— 每一条都对应真实会出现的写法。
   */
  const expected: Array<[string, string]> = [
    ["日晷", "rigui"],
    ["水木清华", "shuimuqinghua"],
    ["综合体育馆", "zonghetiyuguan"],
    ["西体育馆", "xitiyuguan"],
    ["游泳馆", "youyongguan"],
    ["东操", "dongcaochang"],
    ["北操", "beicaochang"],
    ["观畴园", "guanchouyuan"],
    ["听涛园", "tingtaoyuan"],
    ["清芬园", "qingfenyuan"],
    ["经管学院", "jingguanxueyuan"],
    ["艺术博物馆", "yishubowuguan"],
    ["建筑馆", "jianzhuguan"],
    ["罗姆楼", "luomulou"],
    ["南区宿舍", "nanqusushe"],
    ["留学生公寓", "liuxueshenggongyu"]
  ];
  for (const [text, id] of expected) {
    const resolved = resolveLandmark(text);
    assert.equal(resolved?.landmark.id, id, `「${text}」应解析到 ${id}`);
  }
});

test("宿舍楼与教学楼撞号时不能互相顶替", () => {
  /*
   * 清华的宿舍楼和教学楼**编号撞号**：既有「紫荆公寓19号楼」，也有「十九教」。
   * 只按数字匹配就会把宿舍楼丢的东西标到教学楼：
   *
   *   紫荆19号楼 → 归一「紫荆19教」→ 命中「十九教」   ← 指错地方
   *
   * 靠「紫荆N号楼 → 紫荆公寓」这条归一化解决：
   * 「紫荆」二字已经锁定归属，后面的编号不改变身份。
   */
  /*
   * 三处**不同**的地点，用户确认过：
   *
   *   「紫荆学生公寓19号楼」 → 紫荆公寓区里的 19 号楼
   *   「学生公寓19号楼」      → 独立的「19宿舍楼」（北门东侧）
   *   「19宿舍楼」           → 同上
   *
   * 区分靠「紫荆」这个归属词。归一化后「学生公寓19教」是
   * 「紫荆学生公寓19教」的**真子串**，所以带「紫荆」的那条必须写成
   * **完全相等**的别名，才能以 1.0000 压过短写法的 0.9378。
   *
   * 这条断言看着像在陈述常识，其实是在钉住一个很脆的机制：
   * 一旦有人把「紫荆学生公寓19号楼」这条别名删掉（觉得「19宿舍楼」已经覆盖了
   * 「学生公寓19号楼」），它就会静默地掉回 19宿舍楼 ——
   * 把用户从紫荆公寓区指到 300 m 外的另一处宿舍。
   */
  for (const text of [
    "紫荆19号楼",
    "紫荆公寓19号楼",
    "紫荆学生公寓19号楼"
  ]) {
    assert.equal(
      resolveLandmark(text)?.landmark.id,
      "zijinggongyu",
      `「${text}」属于紫荆公寓区，不能落到别处`
    );
  }

  /*
   * 「19号楼」不带任何归属词，宿舍和教学楼都可能 —— 现在会落到「十九教」。
   * 这是既有的数字等价规则决定的，刻意不为它单独开洞：
   * 猜错就是把人指到校园另一头，而「十九教」至少是一个真实的楼号。
   * 记在这里是为了让行为变化可见。
   */
  assert.equal(resolveLandmark("19号楼")?.landmark.id, "shijiujiao");
});

test("独立宿舍楼有自己的条目，不被塞进任何宿舍区", () => {
  /*
   * 用户确认：「19宿舍楼」是一栋**独立存在的楼**，位置在北门东侧、
   * 21/22/23宿舍一带，与「紫荆学生公寓19号楼」是不同地点。
   *
   * 我第一版按「N号宿舍楼 = 某个宿舍区的编号」处理（把「N号宿舍楼」归一成「宿舍」），
   * 方向是错的 —— 那等于抹掉这栋楼的身份，可能把用户塞进紫荆公寓。
   * 独立楼栋必须在字典里单独建条目。
   */
  for (const text of [
    "19宿舍楼",
    "19号宿舍楼",
    "清华大学19号宿舍楼",
    "学生公寓19号楼"
  ]) {
    assert.equal(
      resolveLandmark(text)?.landmark.id,
      "sushelou19",
      `「${text}」应解析到独立的 19宿舍楼`
    );
  }

  /*
   * 反向：它不能和紫荆公寓混为一谈。
   * 两处地点在校园里相距约 300 m，混起来就是把用户指到另一个宿舍区。
   */
  assert.notEqual(resolveLandmark("19宿舍楼")?.landmark.id, "zijinggongyu");
  assert.notEqual(resolveLandmark("19宿舍楼")?.landmark.id, "beiqusushe");

  /*
   * 同一栋楼的两种叫法必须一致：不带「紫荆」就是独立那栋，
   * 带「紫荆」就是紫荆公寓区那栋。两者只差一个归属词，结果却相反 ——
   * 这正是最容易写错、也最值得钉住的地方。
   */
  assert.equal(resolveLandmark("学生公寓19号楼")?.landmark.id, "sushelou19");
  assert.equal(
    resolveLandmark("紫荆学生公寓19号楼")?.landmark.id,
    "zijinggongyu"
  );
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

/**
 * 通用类别词不该被解析成某一栋具体的楼。
 *
 * ## 这里挡的是什么
 *
 * 打分里有一条「一方是另一方的子串」，本意是让 `6教` 能匹配 `6教A座`。
 * 但它也让 `教学楼` 匹配上了 `第一教学楼` —— 后者**包含**前者，
 * 长度比 3/5 打分 0.89，远高于阈值 0.72。
 *
 * 于是用户随手写的「教学楼」会被解析成「一教」，并被放到地图上的
 * 某个具体位置：用户没说是哪一栋，系统却替他选了一栋。
 * 这正是「宁可不返回，也不要把用户指到别的楼」要避免的情况。
 *
 * 更隐蔽的是，`normalizePlaceText` 会把「教学楼」压成「教」
 * （删「教学」、再把「楼」统一成「教」），所以判断必须在压缩之前做，
 * 否则输入已经变成「教」，看不出它原本是个通用词。
 */
test("通用类别词不被解析成具体的楼", () => {
  const generic = [
    "教学楼",
    "教室",
    "楼",
    "馆",
    "教",
    "宿舍",
    "宿舍楼",
    "公寓",
    "食堂",
    "餐厅",
    "操场",
    "校门",
    "附近"
  ];

  for (const word of generic) {
    assert.equal(
      resolveLandmark(word),
      null,
      `「${word}」只表示类别，不该被解析成某一栋楼`
    );
  }
});

test("带编号的说法仍然能解析（别把通用词拦截做过头）", () => {
  const shouldResolve: Array<[string, string]> = [
    ["六教", "六教"],
    ["第六教学楼", "六教"],
    ["6教", "六教"],
    ["六号楼", "六教"],
    ["三教", "三教"],
    ["第三教学楼", "三教"],
    ["十一教", "十一教"],
    ["一教", "一教"],
    ["六教A座三层", "六教"]
  ];

  for (const [input, expected] of shouldResolve) {
    const result = resolveLandmark(input);
    assert.ok(result, `「${input}」应当能解析`);
    assert.equal(
      result.landmark.name,
      expected,
      `「${input}」应解析成「${expected}」`
    );
  }
});

test("本身就是楼名的通用词不受拦截影响", () => {
  // 「图书馆」也是通用类别词，但它确实是一栋楼的标准名，
  // 拦截时不能把这种正常输入一起挡掉。
  const result = resolveLandmark("图书馆");
  assert.ok(result, "「图书馆」本身就是楼名，应当能解析");
  assert.equal(result.landmark.name, "图书馆");
});
