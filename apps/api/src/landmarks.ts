/**
 * 校园地点字典与地名解析。
 *
 * ## 这个模块解决什么
 *
 * 「六教 A 座三层」「第六教学楼」「6教」在校园里指的是同一个地方。用户会
 * 用其中任意一种写法，而系统需要把它们归一到同一个坐标，才能做「附近匹配」。
 *
 * ## 最大的风险不是匹配不上，而是**匹配错**
 *
 * 校园地名里充满了互相包含的情况：
 *
 *   一教 / 十一教      二教 / 十二教      三教 / 十三教      九教 / 十九教
 *   图书馆 / 图书馆北馆    东区食堂 / 西区食堂
 *
 * 朴素的 n-gram 相似度会把「一教」和「十一教」算得极像（它们共享全部字符），
 * 但这两栋楼在校园里离得很远。匹配错了的后果是用户跑到错误的地点去找丢失的
 * 东西 —— 比匹配不上严重得多。所以这里的策略是：
 *
 *   1. **数字必须精确相等**。这是最关键的一条：把「一/二/三…」和阿拉伯数字
 *      统一成同一种形式后，要求数字标记完全一致。「一教」与「十一教」因此
 *      永远不会互相匹配，无论字面相似度多高。
 *   2. **方向与校区修饰词必须一致**（东/西/南/北、新/老）。
 *   3. 相似度不达标就**返回 null**，不硬凑最近邻。宁可退回纯文本匹配，
 *      也不给一个错误坐标。
 *
 * ## 坐标的可靠性
 *
 * 下面的经纬度是**近似值**（依据清华园的大致方位手工估算），用途是给
 * 「附近」一个可用的参照。它们不是测绘结果。
 *
 * ⚠️ **不要试图用校园示意图去反推更准的坐标。** 2025 校园地图只是示意
 * 校园里有哪些建筑，**不按比例**，真正定位要用高德。我实测过：
 * 拿图上已有地标做最小二乘拟合，留出验证的误差达到 570~1011 m ——
 * 用那种图算出来的「精确」坐标只是假精度，比标个大致方位更危险。
 * 新增地标时按**区域语义**摆放即可（落在正确那一片宿舍/教学区里），
 * 别追求百米内的精度。
 *
 * 好消息是这个误差会自我修正：真实上报流程里用户是用 `wx.chooseLocation`
 * 在地图上**亲自选点**的，那个坐标才是权威值；字典主要用于「地名 → 坐标」
 * 的兜底和筛选。若发现某个地点偏差较大，直接改这里的数值即可。
 *
 * 坐标系是 **gcj02**（火星坐标系），与微信 `<map>` 组件、`wx.chooseLocation`
 * 返回的坐标系一致，不需要转换。
 */

export interface CampusLandmark {
  /** 稳定标识，存进数据库用，改名不影响数据。 */
  id: string;
  /** 标准展示名。 */
  name: string;
  /** 用户可能输入的各种写法。 */
  aliases: string[];
  latitude: number;
  longitude: number;
  /** 大致区域，用于「同一片区域」的宽松匹配。 */
  zone: string;
}

/**
 * 清华园地点字典。
 *
 * 排序不影响匹配结果（匹配是按分数取最优），但按区域分组便于人工维护。
 */
export const CAMPUS_LANDMARKS: CampusLandmark[] = [
  // ── 教学区 ──
  {
    id: "yijiao",
    name: "一教",
    aliases: ["第一教学楼", "一教学楼", "1教", "1号楼", "一教A座", "一号楼"],
    latitude: 40.0008,
    longitude: 116.3235,
    zone: "教学区"
  },
  {
    id: "erjiao",
    name: "二教",
    aliases: ["第二教学楼", "二教学楼", "2教", "2号楼", "二教204", "二号楼"],
    latitude: 40.0015,
    longitude: 116.3218,
    zone: "教学区"
  },
  {
    id: "sanjiao",
    name: "三教",
    aliases: ["第三教学楼", "三教学楼", "3教", "3号楼", "三教一段", "三号楼"],
    latitude: 40.0021,
    longitude: 116.3262,
    zone: "教学区"
  },
  {
    id: "sijiao",
    name: "四教",
    aliases: ["第四教学楼", "四教学楼", "4教", "4号楼", "四号楼"],
    latitude: 39.9995,
    longitude: 116.3268,
    zone: "教学区"
  },
  {
    id: "wujiao",
    name: "五教",
    aliases: ["第五教学楼", "五教学楼", "5教", "5号楼", "五号楼"],
    latitude: 40.0028,
    longitude: 116.3231,
    zone: "教学区"
  },
  {
    id: "liujiao",
    name: "六教",
    aliases: ["第六教学楼", "六教学楼", "6教", "6号楼", "六教A座", "六教B座", "六教a座", "六号楼"],
    latitude: 40.0034,
    longitude: 116.3288,
    zone: "教学区"
  },
  {
    id: "shiyijiao",
    name: "十一教",
    aliases: ["第十一教学楼", "十一教学楼", "11教", "11号楼", "十一号楼"],
    latitude: 40.0043,
    longitude: 116.3321,
    zone: "教学区"
  },
  {
    id: "shierjiao",
    name: "十二教",
    aliases: ["第十二教学楼", "十二教学楼", "12教", "12号楼", "十二号楼"],
    latitude: 40.0049,
    longitude: 116.3306,
    zone: "教学区"
  },
  {
    id: "shisanjiao",
    name: "十三教",
    aliases: ["第十三教学楼", "十三教学楼", "13教", "13号楼", "十三号楼"],
    latitude: 40.0054,
    longitude: 116.3291,
    zone: "教学区"
  },
  {
    id: "jiujiao",
    name: "九教",
    aliases: ["第九教学楼", "九教学楼", "9教", "9号楼", "九号楼"],
    latitude: 40.0048,
    longitude: 116.3332,
    zone: "教学区"
  },
  {
    id: "shijiujiao",
    name: "十九教",
    aliases: ["第十九教学楼", "十九教学楼", "19教", "19号楼", "十九号楼"],
    latitude: 40.006,
    longitude: 116.3315,
    zone: "教学区"
  },
  {
    id: "zhulou",
    name: "主楼",
    aliases: ["主楼前", "主楼广场"],
    latitude: 40.0009,
    longitude: 116.3262,
    zone: "教学区"
  },
  {
    id: "mengminweilou",
    name: "蒙民伟楼",
    aliases: ["蒙民伟楼", "蒙民伟音乐厅", "蒙楼"],
    latitude: 40.0008,
    longitude: 116.3221,
    zone: "教学区"
  },
  {
    id: "lizhaoji",
    name: "李兆基科技大楼",
    aliases: ["李兆基科技大楼", "李兆基楼", "科技大楼"],
    latitude: 40,
    longitude: 116.3255,
    zone: "教学区"
  },
  {
    id: "luomulou",
    name: "罗姆楼",
    aliases: ["罗姆楼", "罗姆电子工程馆", "电子系馆"],
    latitude: 40.003,
    longitude: 116.334,
    zone: "教学区"
  },
  {
    id: "weiqinglou",
    name: "伟清楼",
    aliases: ["伟清楼"],
    latitude: 40.0026,
    longitude: 116.3322,
    zone: "教学区"
  },
  {
    id: "huanjinglou",
    name: "环境楼",
    aliases: ["环境楼", "环境学院楼", "环境系馆"],
    latitude: 40.0055,
    longitude: 116.333,
    zone: "教学区"
  },
  {
    id: "shengwuguan",
    name: "生物馆",
    aliases: ["生物馆", "生物系馆", "生命科学馆"],
    latitude: 40.0024,
    longitude: 116.3189,
    zone: "教学区"
  },
  {
    id: "huaxueguan",
    name: "化学馆",
    aliases: ["化学馆", "化学系馆"],
    latitude: 40.0027,
    longitude: 116.3168,
    zone: "教学区"
  },
  {
    id: "wulixi",
    name: "物理系",
    aliases: ["物理系", "物理系馆", "物理楼"],
    latitude: 40.0031,
    longitude: 116.3178,
    zone: "教学区"
  },
  {
    id: "shuxuexi",
    name: "数学系",
    aliases: ["数学系", "数学系馆", "数学楼"],
    latitude: 40.0035,
    longitude: 116.3192,
    zone: "教学区"
  },
  {
    id: "shundelou",
    name: "舜德楼",
    aliases: ["舜德楼", "舜德"],
    latitude: 40.0019,
    longitude: 116.3229,
    zone: "教学区"
  },
  {
    id: "jingguanxueyuan",
    name: "经管学院",
    aliases: ["经管学院", "经济管理学院", "经管楼", "伟伦楼"],
    latitude: 40.0023,
    longitude: 116.3249,
    zone: "教学区"
  },
  {
    id: "jianzhuguan",
    name: "建筑馆",
    aliases: ["建筑馆", "建筑学院", "梁銶琚楼"],
    latitude: 39.9999,
    longitude: 116.3189,
    zone: "教学区"
  },
  // ── 图书馆区 ──
  {
    id: "tushuguan",
    name: "图书馆",
    aliases: ["老图书馆", "图书馆南馆", "library", "图书馆二层"],
    latitude: 40.0022,
    longitude: 116.3203,
    zone: "图书馆区"
  },
  {
    id: "tushuguanbeiguan",
    name: "图书馆北馆",
    aliases: ["北馆", "老馆", "图书馆北"],
    latitude: 40.0029,
    longitude: 116.3201,
    zone: "图书馆区"
  },
  {
    id: "liwenzhengguan",
    name: "李文正馆",
    aliases: ["李文正图书馆", "逸夫馆", "逸夫图书馆", "图书馆新馆", "新馆"],
    latitude: 40.0025,
    longitude: 116.3215,
    zone: "图书馆区"
  },
  // ── 校门区 ──
  {
    id: "erxiaomen",
    name: "二校门",
    aliases: ["二校门东侧", "二校门西侧", "老校门"],
    latitude: 40.0001,
    longitude: 116.3185,
    zone: "校门区"
  },
  {
    id: "dongmen",
    name: "东门",
    aliases: ["东校门", "主校门", "东门内", "东门外"],
    latitude: 40.0037,
    longitude: 116.3352,
    zone: "校门区"
  },
  {
    id: "ximen",
    name: "西门",
    aliases: ["西校门", "西门内", "西门外"],
    latitude: 39.9997,
    longitude: 116.3122,
    zone: "校门区"
  },
  {
    id: "nanmen",
    name: "南门",
    aliases: ["南校门", "南门内", "南门外"],
    latitude: 39.9985,
    longitude: 116.3248,
    zone: "校门区"
  },
  {
    id: "beimen",
    name: "北门",
    aliases: ["北校门", "北门内", "北门外"],
    latitude: 40.0093,
    longitude: 116.3235,
    zone: "校门区"
  },
  {
    id: "dongnanmen",
    name: "东南门",
    aliases: ["东南校门", "东南门内"],
    latitude: 39.9992,
    longitude: 116.3302,
    zone: "校门区"
  },
  {
    id: "dongbeimen",
    name: "东北门",
    aliases: ["东北校门", "东北门内"],
    latitude: 40.0085,
    longitude: 116.3298,
    zone: "校门区"
  },
  {
    id: "xinanmen",
    name: "西南门",
    aliases: ["西南校门"],
    latitude: 39.9988,
    longitude: 116.3145,
    zone: "校门区"
  },
  {
    id: "xibeimen",
    name: "西北门",
    aliases: ["西北校门"],
    latitude: 40.0085,
    longitude: 116.3158,
    zone: "校门区"
  },
  // ── 老区 ──
  {
    id: "daxuetang",
    name: "大礼堂",
    aliases: ["礼堂"],
    latitude: 40.0013,
    longitude: 116.3175,
    zone: "老区"
  },
  {
    id: "gongziting",
    name: "工字厅",
    aliases: ["工字厅前", "工字厅后"],
    latitude: 40.0019,
    longitude: 116.3169,
    zone: "老区"
  },
  {
    id: "jinnanchun",
    name: "近春园",
    aliases: ["近春园遗址", "荷塘", "近春园荷塘"],
    latitude: 40.0031,
    longitude: 116.3152,
    zone: "老区"
  },
  {
    id: "xicaochang",
    name: "西大操场",
    aliases: ["西操", "西大操场", "西操场"],
    latitude: 40.0022,
    longitude: 116.3138,
    zone: "老区"
  },
  {
    id: "shuimushuyuan",
    name: "水木书院",
    aliases: ["水木书院楼下", "书院"],
    latitude: 40.0029,
    longitude: 116.3196,
    zone: "老区"
  },
  {
    id: "qinghuaxuetang",
    name: "清华学堂",
    aliases: ["学堂"],
    latitude: 40.0009,
    longitude: 116.3169,
    zone: "老区"
  },
  {
    id: "rigui",
    name: "日晷",
    aliases: ["日晷", "日晷台"],
    latitude: 40.001,
    longitude: 116.3178,
    zone: "老区"
  },
  {
    id: "shuimuqinghua",
    name: "水木清华",
    aliases: ["水木清华", "水木清华轩"],
    latitude: 40.0033,
    longitude: 116.3156,
    zone: "老区"
  },
  {
    id: "yishubowuguan",
    name: "艺术博物馆",
    aliases: ["艺术博物馆", "艺博", "清华艺博", "艺术馆"],
    latitude: 39.9994,
    longitude: 116.3145,
    zone: "老区"
  },
  // ── 生活区 ──
  {
    id: "dongqushitang",
    name: "东区食堂",
    aliases: ["东区食堂一层", "东区食堂二层", "东食堂", "东区"],
    latitude: 40.0052,
    longitude: 116.3253,
    zone: "生活区"
  },
  {
    id: "xiqushitang",
    name: "西区食堂",
    aliases: ["西区食堂一层", "西食堂", "西区"],
    latitude: 39.9983,
    longitude: 116.3162,
    zone: "生活区"
  },
  {
    id: "zijingcaochang",
    name: "紫荆操场",
    aliases: ["紫操", "紫荆操场东", "紫荆操场南"],
    latitude: 40.0069,
    longitude: 116.3238,
    zone: "生活区"
  },
  {
    id: "zijinggongyu",
    name: "紫荆公寓",
    /*
     * 别名里带「紫荆学生公寓19号楼」是有意的。
     *
     * 用户确认它属于**紫荆公寓区**里的 19 号楼，与独立的「19宿舍楼」
     * （id: sushelou19）是两处地点。这条别名之所以必须显式写出，是因为
     * 归一化之后「学生公寓19教」是「紫荆学生公寓19教」的真子串：
     *
     *   19宿舍楼（别名「学生公寓19号楼」）  分数 0.9378   ← 不写就会赢
     *   紫荆公寓（别名「紫荆学生公寓19号楼」）分数 1.0000
     *
     * 写成完全相等的别名后，紫荆公寓以 1.0000 压过 0.9378，
     * 不需要在打分里加任何「紫荆优先」的特例。
     */
    aliases: [
      "紫荆学生公寓",
      "紫荆学生公寓区",
      "紫荆公寓区",
      "紫荆学生公寓19号楼",
      "紫荆公寓19号楼",
      "紫荆1号楼",
      "紫荆"
    ],
    latitude: 40.0078,
    longitude: 116.3215,
    zone: "生活区"
  },
  {
    id: "taoliyuan",
    name: "桃李园",
    aliases: ["桃李园餐厅", "桃李", "桃李园一层"],
    latitude: 40.0062,
    longitude: 116.3189,
    zone: "生活区"
  },
  {
    id: "zijingyuanshitang",
    name: "紫荆园食堂",
    aliases: ["紫荆园", "紫荆食堂", "紫荆园餐厅", "紫荆园一层", "紫荆园二层"],
    latitude: 40.0068,
    longitude: 116.3222,
    zone: "生活区"
  },
  {
    id: "tingtaoyuan",
    name: "听涛园",
    aliases: ["听涛园食堂", "听涛园餐厅", "听涛园一层", "听涛园二层"],
    latitude: 40.0043,
    longitude: 116.3288,
    zone: "生活区"
  },
  {
    id: "guanchouyuan",
    name: "观畴园",
    aliases: ["观畴园食堂", "观畴园餐厅", "观畴园一层", "观畴园二层"],
    latitude: 40.0056,
    longitude: 116.3272,
    zone: "生活区"
  },
  {
    id: "qingfenyuan",
    name: "清芬园",
    aliases: ["清芬园食堂", "清芬园餐厅", "清芬园一层", "清芬园二层"],
    latitude: 40.0025,
    longitude: 116.3231,
    zone: "生活区"
  },
  {
    id: "dingxiangyuan",
    name: "丁香园",
    aliases: ["丁香园食堂", "丁香园餐厅", "丁香"],
    latitude: 40.0054,
    longitude: 116.3245,
    zone: "生活区"
  },
  {
    id: "zhilanyuan",
    name: "芝兰园",
    aliases: ["芝兰园食堂", "芝兰园餐厅", "芝兰"],
    latitude: 40.0032,
    longitude: 116.3312,
    zone: "生活区"
  },
  {
    id: "yushuyuan",
    name: "玉树园",
    aliases: ["玉树园食堂", "玉树园餐厅", "玉树"],
    latitude: 40.0028,
    longitude: 116.3292,
    zone: "生活区"
  },
  {
    id: "nanqusushe",
    name: "南区宿舍",
    aliases: ["南区", "南区学生宿舍", "南区公寓"],
    latitude: 39.9995,
    longitude: 116.3152,
    zone: "生活区"
  },
  {
    id: "beiqusushe",
    name: "北区宿舍",
    aliases: ["北区", "北区学生宿舍", "北区公寓"],
    latitude: 40.009,
    longitude: 116.3202,
    zone: "生活区"
  },
  {
    /*
     * 「19宿舍楼」——线上回填报的第三条未匹配地点。
     *
     * 用户确认这是一栋**独立存在的楼**，位置在**北门东侧、21/22/23宿舍一带**。
     *
     * 所以它必须**单独建条目**，不能靠「N宿舍楼 → 某宿舍区」的编号规则去推：
     * 那样等于抹掉这栋楼的身份，轻则匹配不上，重则塞进紫荆公寓，又是一次「指错地方」。
     *
     * ⚠️ **坐标只是「大致在这个片区」的量级，不要当成可用的定位。**
     *
     * 我一开始想按 2025 校园地图的像素比例反算经纬度，用户指出那张图
     * **只是示意校园里有哪些建筑，不按比例**，真正定位要用高德。
     * 我实测过那条路：用图上已有地标做最小二乘拟合，留出验证的误差达到
     * 570~1011 m —— 印证了「不按比例」。所以我没有采用拟合结果，
     * 改用**区域语义**：以字典里既有的「北门」坐标为锚，只保证它落在
     * 「北门东侧那一片宿舍」里，不声称百米级精度。
     *
     * 真正可靠的定位来自 `wx.chooseLocation`：用户在高德地图上亲手选的点，
     * 那才是权威坐标（`coordinate_source = 'user'`，实心图钉）。
     * 字典这一层只负责「用户没选点时，至少别把图钉丢在校园外」。
     *
     * 三处地点（用户确认）：
     *   「19宿舍楼」            → 本条目（北门东侧，独立一栋）
     *   「学生公寓19号楼」        → 本条目（与上者是同一栋的另一种叫法）
     *   「紫荆学生公寓19号楼」     → **紫荆公寓区**里的 19 号楼，见 id: zijinggongyu
     *
     * 区分靠「紫荆」这个归属词：归一化后「学生公寓19教」是
     * 「紫荆学生公寓19教」的真子串，所以紫荆那条必须写成完全相等的别名
     * 才能以 1.0000 压过本条目对短写法的 0.9378。
     */
    id: "sushelou19",
    name: "19宿舍楼",
    /*
     * 别名里带上「学生公寓19号楼」。
     *
     * 不带这个别名时它会归一成「学生公寓19教」，直接撞上「19教」→ 命中「十九教」，
     * 又一次把宿舍指成教学楼。
     *
     * 刻意**不**收「紫荆…」写法：那是紫荆公寓区的楼，收了就会把用户
     * 指到 300 m 外的另一个宿舍区。
     *
     * 也刻意**不**收「19号楼」：完全不带归属词，可能是宿舍也可能是教学楼，
     * 猜错就是把人指到校园另一头，宁可不给坐标。
     */
    aliases: [
      "19号宿舍楼",
      "清华大学19号宿舍楼",
      "十九宿舍楼",
      "学生公寓19号楼",
      "清华大学学生公寓19号楼"
    ],
    latitude: 40.0095,
    longitude: 116.3243,
    zone: "生活区"
  },
  {
    id: "liuxueshenggongyu",
    name: "留学生公寓",
    aliases: ["留学生公寓", "留学生楼", "国际学生公寓"],
    latitude: 40.0072,
    longitude: 116.3272,
    zone: "生活区"
  },
  // ── 体育区 ──
  {
    id: "dongcaochang",
    name: "东大操场",
    aliases: ["东操", "东操场", "东大操场"],
    latitude: 40.0042,
    longitude: 116.3305,
    zone: "体育区"
  },
  {
    id: "beicaochang",
    name: "北操",
    aliases: ["北操场", "北辰操场"],
    latitude: 40.0094,
    longitude: 116.3225,
    zone: "体育区"
  },
  {
    id: "zonghetiyuguan",
    name: "综合体育馆",
    aliases: ["综合体育馆", "综体", "综合馆"],
    latitude: 40.006,
    longitude: 116.3268,
    zone: "体育区"
  },
  {
    id: "xitiyuguan",
    name: "西体育馆",
    aliases: ["西体育馆", "西体", "体育馆"],
    latitude: 40.0007,
    longitude: 116.3148,
    zone: "体育区"
  },
  {
    id: "youyongguan",
    name: "游泳馆",
    aliases: ["游泳馆", "游泳池"],
    latitude: 40.0087,
    longitude: 116.3243,
    zone: "体育区"
  }
];

/** 中文数字 → 阿拉伯数字。只处理校园地名会用到的范围。 */
const CHINESE_DIGITS: Record<string, string> = {
  〇: "0",
  零: "0",
  一: "1",
  壹: "1",
  二: "2",
  两: "2",
  貳: "2",
  贰: "2",
  三: "3",
  叁: "3",
  四: "4",
  肆: "4",
  五: "5",
  伍: "5",
  六: "6",
  陆: "6",
  七: "7",
  柒: "7",
  八: "8",
  捌: "8",
  九: "9",
  玖: "9",
  十: "10"
};

/**
 * 把中文数字词转成阿拉伯数字。
 *
 * 「十一」→「11」、「二十」→「20」、「十九」→「19」。
 * 这个转换是「一教 ≠ 十一教」能成立的前提：如果只做字符级相似度，
 * 「一」是「十一」的子串，两者会被算得很像。
 */
function chineseNumberToArabic(text: string): string {
  // 处理「十X」「X十」「X十Y」这类组合
  return text
    .replace(/([一二三四五六七八九])?十([一二三四五六七八九])?/g, (_m, tens, ones) => {
      const t = tens ? CHINESE_DIGITS[tens] : "1";
      const o = ones ? CHINESE_DIGITS[ones] : "0";
      return `${Number(t) * 10 + Number(o)}`;
    })
    .replace(/[〇零一壹二两貳贰三叁四肆五伍六陆七柒八捌九玖]/g, (c) => CHINESE_DIGITS[c] ?? c);
}

/**
 * 楼层表达：数字 + 「层/楼/楼」。
 *
 * 例如「紫荆食堂二楼」「图书馆一楼大厅」里的「二楼」「一楼」说的是**第几层**，
 * 不是「二号楼」「一号楼」。收尾的「层」也要收，「三教一层」整段是楼层。
 *
 * 只认**单个数字位**：这样「紫荆公寓12号楼」里的「12号楼」不会被当成楼层剥掉
 * （12 是两位），而「12楼」这种楼层写法本来也没人会用在校园地点里。
 */
const FLOOR_EXPRESSION = "([0-9])(层|楼|楼)";

/**
 * 明确带楼层语义的场所词。
 *
 * 楼层表达只有在这些词**之前**才剥：食堂/餐厅/图书馆/公寓/宿舍/馆 里说「二楼」
 * 一定是指楼层。反过来，教学楼说「6楼」也可以指楼层，但那同样是前面有场所词
 * （「三教楼下」），所以用「前一个字是不是本类后缀字」判断就够了。
 */
const FLOOR_VENUE_SUFFIX = "食堂|餐厅|图书馆|公寓|宿舍|馆|厅|楼|教";

/**
 * 地点文本规范化。目标：让「第六教学楼」「6教」「六教」变成同一个字符串。
 *
 * 顺序很重要 —— 必须先转数字再删修饰词，否则「第」被删掉后剩下「六教学楼」，
 * 数字转换的上下文就丢了。
 */
export function normalizePlaceText(value: string): string {
  if (!value) return "";

  let text = value.normalize("NFKC").toLocaleLowerCase("zh-CN");

  // 去掉空白与标点
  text = text.replace(/[\s\p{P}\p{S}]+/gu, "");

  // 中文数字 → 阿拉伯数字（在删修饰词之前）
  text = chineseNumberToArabic(text);

  // 去掉修饰词。「第」「教学」是最大的噪音来源：
  // 「第六教学楼」→「6楼」，「6教」→「6教」。
  text = text.replace(/第/g, "");
  text = text.replace(/教学/g, "");

  /*
   * 先剥**楼层**，再统一「楼 → 教」的后缀。
   *
   * 顺序不能反，而且这一步非有不可。曾经这里是**无差别**的
   * `楼 → 教` 替换，于是：
   *
   *   紫荆食堂二楼  →(数字转换)→ 紫荆食堂2楼 →(楼→教)→ 紫荆食堂2教 → 命中「二教」
   *
   * 「紫荆食堂二楼」被判成了「二教」—— 用户在紫荆公寓南边丢了伞，
   * 地图却把他指到校园中间的二教。这比匹配不上严重得多：
   * 匹配不上只是没有图钉，匹配错是**指错地方**。
   * 同样的 bug 还会让「图书馆一楼大厅」归一成「图书馆1教大厅」。
   *
   * 剥掉楼层之后，「紫荆食堂二楼」→「紫荆食堂」，落到紫荆园食堂；
   * 「图书馆一楼大厅」→「图书馆」，落在图书馆。
   */
  text = text.replace(
    new RegExp(`(${FLOOR_VENUE_SUFFIX})${FLOOR_EXPRESSION}`, "g"),
    "$1"
  );

  /*
   * 宿舍楼号归一。这是线上真实踩到的第二条：启动日志报
   *
   *   未匹配：清华大学19号宿舍楼
   *
   * 而且比「匹配不上」还糟 —— 同一套数字规则会把它**认成教学楼**：
   *
   *   19号楼      → 19教 → 命中「十九教」
   *   紫荆19号楼   → 紫荆19教 → 命中「十九教」
   *
   * 清华的宿舍楼和教学楼**编号是撞号的**（既有紫荆19号楼，也有十九教），
   * 所以只看数字无法区分，必须靠「宿舍/公寓」这个词本身来定归属。
   *
   * ⚠️ 这里**刻意不做**的一件事：「N号宿舍楼」「N宿舍楼」**不**归一成「宿舍」。
   *
   * 我第一版就是这么写的，被用户纠正了：清华的「19宿舍楼」是一栋**独立存在
   * 的楼**，与「紫荆学生公寓19号楼」「学生公寓19号楼」是三处不同地点。
   * 把它压成「宿舍」等于抹掉它的身份 —— 轻则匹配不到，重则塞进某个宿舍区，
   * 又是一次「指错地方」。所以独立楼栋必须在字典里单独建条目
   * （见 id: "sushelou19"），而不是靠编号规则去推。
   *
   * 只保留下面这条真正有把握的等价：「紫荆N号楼」就是紫荆公寓 N 号楼
   * （紫荆公寓本身就是编号 1~2x 的公寓区，且「紫荆」二字已锁定归属）。
   * 顺带把学校名前缀摘掉，否则「清华19号宿舍楼」会带着噪音进相似度计算。
   */
  text = text.replace(/清华(大学)?/g, "");
  text = text.replace(/(紫荆)\d+号?(楼|公寓楼)/g, "紫荆公寓");

  // 统一后缀：楼 / 号楼 → 教（这样「6楼」「6号楼」和「6教」等价）
  text = text.replace(/号楼|楼/g, "教");
  // 去掉方向与位置修饰，它们不改变地点身份，只改变更精确的位置
  text = text.replace(/附近|旁边|门口|门前|周边|一带|区域/g, "");
  // 去掉「座」及其楼层收尾（「a座三层」→「a」）
  text = text.replace(/座.*$/g, "");

  return text;
}

/**
 * 提取「地点标记」——数字前缀加类型后缀，例如「6教」「19教」。
 *
 * 这是防误匹配的关键：只要两个文本都能提取出数字标记，就要求它们完全相等。
 * 「1教」与「11教」的标记不同，直接判定不匹配，不再进入相似度计算。
 */
function placeMarker(text: string): string | null {
  const match = text.match(/^(\d{1,2})(教|馆|食堂|公寓|操场)$/);
  return match ? `${Number(match[1])}${match[2]}` : null;
}

/** 字符二元组集合。 */
function bigrams(value: string): Set<string> {
  const chars = Array.from(value);
  if (chars.length < 2) return new Set(chars);
  const grams = new Set<string>();
  for (let i = 0; i < chars.length - 1; i += 1) {
    grams.add(`${chars[i]}${chars[i + 1]}`);
  }
  return grams;
}

/** 二元组 Jaccard 相似度。 */
function bigramSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const ga = bigrams(a);
  const gb = bigrams(b);
  if (ga.size === 0 || gb.size === 0) return 0;
  let shared = 0;
  for (const gram of ga) if (gb.has(gram)) shared += 1;
  return shared / (ga.size + gb.size - shared);
}

/** 方向修饰词。只保留真正指示**另一栋建筑**的词。 */
const DIRECTIONS = ["东南", "西南", "东北", "西北", "东", "西", "南", "北"];

/**
 * 「入口/方位」类词：说的是**同一栋楼里**具体在哪儿，不是另一栋楼。
 *
 * `normalizePlaceText` 去掉的是「附近/旁边」这类纯修饰，但「南门」「东侧」
 * 这类词里含着方向字，会在 `directionsIn` 里留下一个方向。于是
 * 「图书馆南门」被判成「指明了方向的输入」，而唯一含「南」的候选是
 * **另一个建筑**「图书馆南馆」—— 方向集不等，直接判 0 分，最终
 * 「图书馆南门伞架」整个匹配不到、坐标留 NULL、地图上一条都没有。
 *
 * 所以这一类的方向字必须在算方向之前就摘掉：它们描述的是入口，
 * 不改变地点身份。
 *
 * 注意「门」不能单独当一个词 —— 「二校门」是**正式地名**，
 * 它的「门」必须留着，否则归一成「二校」再去匹配「二校门」就错位了。
 * 所以这里只收「X门」这种两字组合。
 */
const ENTRANCE_WORDS = [
  "东南门", "西南门", "东北门", "西北门",
  "东门", "南门", "西门", "北门",
  "东侧", "南侧", "西侧", "北侧",
  "东边", "南边", "西边", "北边",
  "东门内", "南门内", "西门内", "北门内"
];

/**
 * 具体杂物词：说出「东西放在哪个家具上」，而不是「在哪栋楼」。
 *
 * 用户写地点时几乎总会带上这些词（「图书馆南门**伞架**」），它们不影响
 * 地点身份，但会**挡住结尾**：`图书馆南门伞架` 以「伞架」结尾，
 * 摘入口词的那一步找不到「南门」，整条就匹配不到。
 *
 * 所以必须先摘杂物词、再摘入口词。
 *
 * 只收**具体物件**，不收「食堂/操场/公寓」这类场地词 —— 那些是
 * 字典正式名的一部分（「桃李园**餐厅**」），摘掉会把地名本身弄坏。
 */
const OBJECT_WORDS = [
  "伞架", "快递柜", "快递架", "长椅", "椅子", "桌椅",
  "储物柜", "柜子", "书架", "讲台", "前台", "吧台", "自助机",
  "饮水机", "售货机", "充电桩", "停车架", "车棚", "垃圾桶",
  "洗手间", "卫生间", "厕所", "楼梯间", "楼梯口", "楼梯",
  "阅览室", "自习室", "休息区", "等候区", "座位", "桌上", "桌下",
  "椅子上", "地上", "角落", "门厅", "大厅", "走廊", "过道"
];

/**
 * 摘掉**结尾**的杂物词与入口/方位词，可重复
 * （「图书馆南门伞架」→「图书馆南门」→「图书馆」）。
 *
 * 只处理结尾：中文地点里修饰几乎总在尾部。摘的过程是「先杂物、后入口」，
 * 因为杂物词往往在入口词外面（南门**伞架**）。
 *
 * ⚠️ 与 `normalizePlaceText` 里那条「去掉方向」的替换不同：那条注释说
 * 「方向不改变地点身份」，但 `directionsIn` 仍然看得见这些方向，
 * 两条其实是矛盾的。这里不动那条（它的行为已被既有测试覆盖），
 * 只在打分阶段补齐这个缺口。
 */
function stripTrailingDirectionWords(text: string): string {
  let result = text;
  // 上界给宽一点：一层杂物 + 一层入口 + 一层方位，三轮够用。
  for (let guard = 0; guard < 6; guard += 1) {
    const hit = [...OBJECT_WORDS, ...ENTRANCE_WORDS].find(
      // 必须留下**非空**的词干：「伞架」这种整体输入不该被摘成空串，
      // 那样它会匹配到第一个候选（子串包含 0/0 的退化情形）。
      (word) => result.length > word.length && result.endsWith(word)
    );
    if (!hit) break;
    result = result.slice(0, -hit.length);
  }
  return result;
}

function directionsIn(text: string): Set<string> {
  const found = new Set<string>();
  // 「东南」这类双字词要先判，避免「东」「南」各记一次导致集合法比较失真。
  for (const word of DIRECTIONS) {
    if (text.includes(word)) found.add(word);
  }
  if (found.has("东南") || found.has("东北") || found.has("西南") || found.has("西北")) {
    // 双字方向已覆盖，去掉被它包含的单字
    if (found.has("东南")) found.delete("东"), found.delete("南");
    if (found.has("东北")) found.delete("东"), found.delete("北");
    if (found.has("西南")) found.delete("西"), found.delete("南");
    if (found.has("西北")) found.delete("西"), found.delete("北");
  }
  return found;
}

/**
 * 计算候选写法与输入的匹配分（0~1）。
 *
 * 这里的规则是几轮修正后的结果，每条都对应一个真实的地名碰撞：
 *
 * - **数字标记必须精确相等**：挡住「一教 / 十一教」。
 * - **输入指定了方向而候选没有（或相反）→ 直接不匹配**：
 *   用户说「图书馆北馆」，就不该落到「图书馆」。
 * - **输入没指定方向而候选有 → 扣分而非排除**：
 *   用户输「图书馆」时，「图书馆」应赢过「图书馆北馆」，但后者仍可作为
 *   次优候选（0.75，刚好过阈值）。一开始我写成直接排除，结果
 *   「图书馆」永远匹配不到「图书馆北馆」，而现实中后者才是主馆。
 * - **包含关系按长度比给分**：`6教` ⊂ `6教a座` 可信度高；
 *   `教` ⊂ `图书馆` 这种长度悬殊的会被压到阈值以下。
 */
function scoreLabel(normalized: string, candidate: string): number {
  const inputMarker = placeMarker(normalized);
  const candidateMarker = placeMarker(candidate);

  if (inputMarker && candidateMarker && inputMarker !== candidateMarker) {
    return 0;
  }

  /*
   * 这里曾经有一条「宿舍/公寓 与 教学楼 绝不互相顶替」的硬排除（按类别词
   * 判分时直接返回 0）。实测**删掉它结果完全不变**：
   *
   *   关闭该排除后，「紫荆19号楼」「紫荆公寓19号楼」「紫荆学生公寓19号楼」
   *   仍然全部落到紫荆公寓 —— 归一化里那条「紫荆N号楼 → 紫荆公寓」已经
   *   独立解决了撞号问题。
   *
   * 一条永远为真的判断比没有判断更糟：它看起来在守一条规则，
   * 让人以为改掉归一化也没关系，而且以后任何依赖它的测试都会静默通过。
   * 所以按实测结果删掉，把撞号问题的解释留在归一化那边（见上）。
   */

  const inputDirs = directionsIn(normalized);
  const candidateDirs = directionsIn(candidate);

  /*
   * 方向词可能只是「同一栋楼的哪个门」，不改变地点身份。
   *
   * 例：「图书馆南门」应当落到「图书馆」，而不是被方向规则判 0 分
   * （唯一含「南」的候选是**另一个建筑**「图书馆南馆」，相似度只有 0.43，
   * 于是整条匹配不到、坐标留 NULL、地图上一条都没有）。
   *
   * 做法是**先摘掉结尾的入口词再比方向**，而不是直接忽略方向 ——
   * 直接忽略会让「东区食堂」匹配上「西区食堂」，那是把用户指到校园另一头。
   * 摘掉之后「东区食堂」是「区食堂」（含「东」是词首，不在结尾，摘不掉），
   * 方向集仍然是 `{东}` 对 `{西}`，照旧判 0。
   *
   * 两侧都摘：输入是「图书馆南门」、候选可能写成「图书馆南门」；
   * 输入是「二校门」、候选是「二校门」时都不受影响（「二校门」以「校门」
   * 结尾，不在入口词表里）。
   */
  const strippedInput = stripTrailingDirectionWords(normalized);
  const strippedCandidate = stripTrailingDirectionWords(candidate);
  const effectiveInputDirs = directionsIn(strippedInput);
  const effectiveCandidateDirs = directionsIn(strippedCandidate);

  if (effectiveInputDirs.size > 0) {
    // 输入指明了方向：候选必须完全一致（「图书馆北馆」≠「图书馆」）。
    const same =
      effectiveCandidateDirs.size === effectiveInputDirs.size &&
      [...effectiveCandidateDirs].every((d) => effectiveInputDirs.has(d));
    if (!same) return 0;
  }

  const noDirectionPenalty =
    effectiveInputDirs.size === 0 && effectiveCandidateDirs.size > 0 ? 0.78 : 1;

  if (normalized === candidate) return 1;

  if (normalized.includes(candidate) || candidate.includes(normalized)) {
    // 一方是另一方的子串：长度差越小越可信。
    const shorter = Math.min(normalized.length, candidate.length);
    const longer = Math.max(normalized.length, candidate.length);
    return (0.72 + 0.28 * (shorter / longer)) * noDirectionPenalty;
  }

  return bigramSimilarity(normalized, candidate) * noDirectionPenalty;
}

export interface LandmarkResolution {
  landmark: CampusLandmark;
  /** 0~1，越高越可信。 */
  confidence: number;
  /** 命中的写法（标准名或某个别名）。 */
  matchedLabel: string;
}

/**
 * 把「用户输入的地点文本」解析成坐标。这是**模糊匹配的实际用武之地**。
 *
 * 用户会写「六教」「第六教学楼」「6教A座三层」，也会写「图书馆北馆」。
 * 这些都不该要求用户去地图上点一次 —— 只要文本能唯一对应到校园里
 * 一个地点，就应当直接用它。
 *
 * ## 为什么放在这里，而不是 server.ts
 *
 * 原先它是 `server.ts` 里的一个私有包装。灌演示数据、回填老数据也都要用
 * 它，而那些逻辑在 `db.ts` 里 —— 从 `server.ts` 导入会形成循环依赖
 * （server → db → server）。它本身几乎不含逻辑（`resolveLandmark` 加一个
 * 固定的 `source: "dictionary"`），放在字典旁边更贴近语义。
 *
 * 解析不出来时返回 null（而不是抛错）。理由：
 *   - 地点匹配是**增强**功能，不该因为地名不在字典里就让整个请求失败；
 *   - 解析失败时调用方退回纯文字匹配，用户仍然拿得到结果。
 *
 * 返回的 `source` 很重要：`dictionary` 表示坐标是根据地名估算的
 * （误差可达百米），前端据此决定措辞 —— 不能对估算坐标说「就在你附近」。
 * 它同时也是「不要把这个点当成用户亲手选的」的依据（见 coordinate_source）。
 *
 * `confidence` 是匹配分（0~1），原先只在上层内部用、不往外透。
 * 透出来是因为调用方需要它来判断「这次匹配有多可信」：
 * 同样是字典命中，`六教` 是精确相等（1.00），而 `图书馆南门伞架`
 * 是靠包含关系加方向规则凑出来的（0.7 上下），后者更该被当成估算。
 */
export interface PlaceResolution {
  coordinates: { latitude: number; longitude: number };
  source: "dictionary";
  landmarkName: string;
  confidence: number;
}

/**
 * 把「用户输入的地点文本」解析成坐标。
 *
 * `landmarks` 可传入**从数据库加载的**地点列表（管理员在后台维护的那份）。
 * 不传时退回这个模块里的常量数组。
 *
 * 为什么默认值仍留着常量：单元测试、纯函数调用、以及数据库还没就绪的
 * 场景都需要一个不依赖 I/O 的确定行为。常量是「默认种子」，
 * 线上以数据库为准（见 landmark-store.ts）。
 */
export function resolveLocationInput(
  text: string | undefined,
  landmarks: CampusLandmark[] = CAMPUS_LANDMARKS
): PlaceResolution | null {
  if (!text?.trim()) return null;

  const resolved = resolveLandmark(text, landmarks);
  if (!resolved) return null;

  return {
    coordinates: {
      latitude: resolved.landmark.latitude,
      longitude: resolved.landmark.longitude
    },
    source: "dictionary",
    landmarkName: resolved.landmark.name,
    confidence: resolved.confidence
  };
}

/**
 * 把用户输入的地点文本解析成校园地点。
 *
 * 解析不出来就返回 **null** —— 刻意不返回「最接近的那个」。原因见文件顶部：
 * 给错坐标比不给坐标更糟。调用方拿到 null 时可以退回纯文本匹配。
 */
/**
 * 只表示「类别」而不指明是哪一个的词。
 *
 * ## 为什么需要这份名单
 *
 * 打分里有一条「一方是另一方的子串」，本意是让 `6教` 能匹配 `6教A座`。
 * 但它也会让 `教学楼` 匹配上 `第一教学楼` —— 后者**包含**前者，
 * 长度比 3/5，算出来 0.89，远高于阈值。于是用户随手写的「教学楼」
 * 会被解析成「一教」，并被放到地图上的某个具体位置。
 *
 * 也就是说：用户没说是哪一栋，系统却替他选了一栋。
 * 这正是「宁可不返回，也不要把用户指到别的楼」要避免的情况，
 * 所以这里显式拦住。
 *
 * 判断放在 `resolveLandmark` 循环之前，而不是改打分公式：
 * 对**某一个**候选做惩罚是治标的，`教学楼` 同时是 `第一教学楼`、
 * `第二教学楼`…`第十九教学楼` 的子串，逐个打压只会变成打地鼠。
 *
 * ## 只列表「类别词」
 *
 * 名单里不能出现真实存在的楼名，否则会把正常输入挡住。
 * 例如「图书馆」虽然也是通用类别，但它确实是一栋楼的标准名，
 * 所以不在此列 —— 靠下面的 `landmarks` 判断兜底（若某个词同时是
 * 某条目的正式名，则不拦）。
 */
const GENERIC_PLACE_WORDS = new Set([
  "教学楼",
  "教室",
  "楼",
  "馆",
  "宿舍",
  "宿舍楼",
  "公寓",
  "食堂",
  "餐厅",
  "操场",
  "体育场",
  "校门",
  "大门",
  "校区",
  "校园",
  "附近",
  "这里",
  "那里"
]);

/**
 * 轻量归一：只做大小写、空白、标点与常见后缀的规整，
 * **不做**数字转换和「教学/楼→教」那套压缩。
 *
 * 用途是「在压缩之前认出这个输入本来是什么词」。
 * 一旦走完 `normalizePlaceText`，通用词就与真实标识符混在一起了。
 */
function normalizeLight(value: string): string {
  if (!value) return "";
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("zh-CN")
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

/** 归一后只剩一个类别后缀字，无法区分是哪一栋。 */
function isBareSuffix(normalized: string): boolean {
  return normalized.length === 1 && "教馆楼".includes(normalized);
}

/**
 * 这个写法是否「只表示类别」。
 *
 * 例外：若它恰好是某条目的**正式名**（如「图书馆」确实是一栋楼的名字），
 * 那它就不是纯类别词，照常参与匹配 —— 否则会把正常输入挡住。
 */
function isGenericPlaceWord(
  text: string,
  landmarks: CampusLandmark[]
): boolean {
  if (!GENERIC_PLACE_WORDS.has(text)) return false;
  return !landmarks.some(
    (landmark) => normalizeLight(landmark.name) === text
  );
}

export function resolveLandmark(
  input: string,
  landmarks: CampusLandmark[] = CAMPUS_LANDMARKS
): LandmarkResolution | null {
  /*
   * 通用类别词不解析 —— 在**后缀归一之前**判断。
   *
   * 顺序很关键：`normalizePlaceText` 会把「教学楼」压成「教」
   * （删「教学」、再把「楼」统一成「教」），于是它就与「6教」的
   * 后缀长得一模一样了。若在归一之后判断，输入已经变成「教」，
   * 认不出它原本是个通用词 —— 这正是第一版漏掉这条的原因。
   *
   * 危害：`教学楼` → `教` → 匹配到 `第一教学楼`（子串包含，长度比 3/5
   * 打分 0.89，远高于阈值 0.72），于是用户没说是哪一栋，系统替他
   * 选了一栋放到地图上。宁可不懂，也不能把人指到别的楼。
   */
  const early = normalizeLight(input);
  if (early && isGenericPlaceWord(early, landmarks)) return null;

  const normalized = normalizePlaceText(input);
  if (!normalized) return null;

  /*
   * 归一后只剩一个后缀字（如「楼」→「教」）也拦掉。
   *
   * 单个「教」是「6教」「11教」「19教」… 的公共后缀，能匹配上
   * 几乎每一栋教学楼，同样属于「不知道是哪一栋」。
   */
  if (isBareSuffix(normalized)) return null;

  // 同一份判断在归一后的写法上也走一遍（例如「第六教学楼」的变体）。
  if (isGenericPlaceWord(normalized, landmarks)) return null;

  let best: LandmarkResolution | null = null;

  for (const landmark of landmarks) {
    for (const label of [landmark.name, ...landmark.aliases]) {
      const candidate = normalizePlaceText(label);
      if (!candidate) continue;

      const score = scoreLabel(normalized, candidate);
      if (score <= 0) continue;

      if (!best || score > best.confidence) {
        best = { landmark, confidence: score, matchedLabel: label };
      }
    }
  }

  // 阈值。低于它宁可不给答案。
  if (!best || best.confidence < 0.72) return null;
  return best;
}

/**
 * 两点间大圆距离（米）。Haversine 公式。
 *
 * 为什么不用简单的欧氏距离：校园虽然只有几公里，但按经纬度直接算欧氏距离
 * 在经度方向会引入 cos(纬度) 的误差（北京约 0.766），
 * 导致「东西方向 1 公里」被算成「南北方向 1 公里」的 1.3 倍。
 */
export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371008.8; // 地球平均半径（米）
  const toRad = (deg: number) => (deg * Math.PI) / 180;

  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;

  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
