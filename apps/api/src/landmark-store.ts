import { CAMPUS_LANDMARKS, type CampusLandmark } from "./landmarks.js";
import type { AppDatabase } from "./db.js";

/**
 * 校园地点字典的持久化与缓存。
 *
 * ## 为什么要有这一层
 *
 * 字典原先只是 `landmarks.ts` 里的一份常量。管理员要改一个坐标，
 * 只能改源码 → 重新打包 → 上传云托管。而校园地点本身是**运营数据**：
 * 新楼启用、旧楼改名、食堂换招牌，这些事情不该等程序员发版。
 *
 * 落库之后，管理员在后台改的东西活过重新部署。代码里的常量降级为
 * **默认种子**，只负责「新库开箱就有一整套常用地点」。
 *
 * ## 缓存为什么必须有
 *
 * 地点匹配在**每次发布、每次编辑、每次「附近」搜索**上都会被调用。
 * 每次都查一次表会把这些热路径全变成一次额外的数据库往返，
 * 而这个数据几乎不变（改一次可能几个月一次）。
 *
 * 所以进程内缓存**整张表**：表很小（几十上百行），一次读完，
 * 之后所有匹配都在内存里跑。管理端写入后调用 `invalidate()` 失效，
 * 下次读时重新加载。
 *
 * 缓存的是**整张表**而不是单条，是因为匹配需要全表扫描做相似度打分 ——
 * 按 id 缓存单条对匹配毫无帮助。
 */
export interface LandmarkRow {
  id: string;
  name: string;
  aliases: string;
  latitude: number;
  longitude: number;
  zone: string;
  source: "seed" | "admin";
  createdAt: string;
  updatedAt: string;
}

/** 提供给管理端编辑用的形状（别名字段是数组，便于表单处理）。 */
export interface EditableLandmark {
  id: string;
  name: string;
  aliases: string[];
  latitude: number;
  longitude: number;
  zone: string;
  source: "seed" | "admin";
}

/**
 * 写入口的输入。
 *
 * 与 `EditableLandmark` 的区别只在 `source`：它是**读出来给人看的**信息
 * （这条是代码默认值还是人改过的），不该由调用方决定 ——
 * 让写入方自己声明来源，等于允许伪造「这是默认值」。
 * 所以 `create`/`update` 都不收 `source`，由 store 统一写 'admin'。
 */
export interface LandmarkInput {
  id: string;
  name: string;
  aliases: string[];
  latitude: number;
  longitude: number;
  zone: string;
}

export interface LandmarkStore {
  /**
   * 取用于匹配的完整地点列表（已缓存，**不含**已删除的）。
   *
   * 直接喂给 `resolveLandmark(input, landmarks)`。
   */
  list(): Promise<CampusLandmark[]>;
  /** 管理端列表：带 source，便于看出哪些是默认值。 */
  listEditable(): Promise<EditableLandmark[]>;
  create(input: LandmarkInput): Promise<void>;
  update(id: string, input: LandmarkInput): Promise<boolean>;
  /**
   * 软删除：写一个墓碑，不是真的 DELETE。
   *
   * 直接 DELETE 会让播种在下次启动时把它「补缺」回来（见 LANDMARKS_TABLE
   * 里 `deleted_at` 的注释）。墓碑既记录「有意删掉了」，又能恢复。
   */
  remove(id: string): Promise<boolean>;
  /** 撤销删除。 */
  restore(id: string): Promise<boolean>;
  /** 写入后让缓存失效。 */
  invalidate(): void;
}

/**
 * 别名以 JSON 数组文本存储，读写都要过这一对函数。
 *
 * 解析失败时**不抛错**，而是当成空数组：别名是用户输入的运营数据，
 * 一行脏数据不该让整张字典加载失败 —— 那会让**全部**地点匹配失效，
 * 包括那些完好的条目。宁可少一个地点的别名，不可整表不可用。
 */
function parseAliases(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

function serializeAliases(aliases: string[]): string {
  return JSON.stringify(aliases);
}

/**
 * 播种：把代码字典里**缺的**条目补进表。
 *
 * ## 为什么是「只补不覆盖、只增不删」
 *
 * 这个函数每次启动都会跑，所以它的语义必须是幂等且**不破坏运营数据**的：
 *
 * - **不覆盖已存在的行**：否则管理员改过的坐标会在下次部署被代码里的
 *   默认值顶掉 —— 那比没有这个功能更糟，因为你以为改好了，过几天又变回去；
 * - **不删除表里的行**：否则管理员删掉一个默认地点，重启又被塞回来；
 * - **只插入缺的 id**：这样代码里**新增**的默认地点能自动出现在线上，
 *   不必手工同步。
 *
 * 反过来的代价是：在代码里**删掉**一个默认地点，线上库不会跟着删。
 * 这是刻意选的 —— 代码不该有能力远程抹掉运营数据。要删就在管理后台删。
 */
export async function seedLandmarks(
  database: AppDatabase,
  defaults: CampusLandmark[] = CAMPUS_LANDMARKS
): Promise<{ inserted: number }> {
  const now = new Date().toISOString();

  /*
   * ## 为什么是 `INSERT IGNORE`，以及为什么**不**包事务
   *
   * 这里踩过一次真实的坑：最初的写法是「先 `SELECT id` 读一遍表里有什么，
   * 再对缺的那些逐个 `INSERT`」。单线程下完全正确，**并发时是错的** ——
   *
   *   - `SELECT` 说「ximen 不在表里」；
   *   - 与此同时管理员在另一个连接上新增/删除了数据；
   *   - 那次 INSERT 基于一个**已经过期的判断**，把状态又改回去。
   *
   * 症状是「我删掉的地点过一阵又自己回来了」，而且只在并发下偶发，
   * 单机测试永远复现不出来。这和播种「不删除、不覆盖」的语义直接矛盾。
   *
   * 所以改成 `INSERT IGNORE`：把「这条已存在了吗」交给数据库用唯一键判断，
   * 不再自己先读一遍。已存在的行整个语句被忽略，**不会更新任何列** ——
   * 正好等于「已存在的不动」。
   *
   * 但**光靠 `INSERT IGNORE` 还不够**：它认的是「表里有没有这一行」，
   * 而软删除的墓碑行是**在表里**的，所以被删掉的默认地点会正确地被跳过。
   * 这正是墓碑必须存在的原因 —— 若直接 DELETE 掉那一行，
   * 下次播种就会认为它「缺」，把它插回来。
   *
   * 试过的一版是 `INSERT ... ON DUPLICATE KEY UPDATE id = id` 加外层事务，
   * 两个都放弃了，原因都来自**实测**而不是推断：
   *   - 那版写法在冲突但无改动时 `affectedRows` 仍返回 1（量过了），
   *     所以「补了几条」这个计数是假的，日志会撒谎；
   *   - 外层事务会带来 REPEATABLE READ 的数据快照，反而让
   *     「先读到旧快照、再基于它写入」这个竞态更难推理。
   *     `INSERT IGNORE` 是单语句、无快照，行为最好预测。
   */
  let inserted = 0;

  for (const landmark of defaults) {
    const result = await database
      .prepare(
        `
        INSERT IGNORE INTO landmarks
          (id, name, aliases, latitude, longitude, zone, source, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'seed', ?, ?)
        `
      )
      .run(
        landmark.id,
        landmark.name,
        serializeAliases(landmark.aliases),
        landmark.latitude,
        landmark.longitude,
        landmark.zone,
        now,
        now
      );

    /*
     * `changes` 为 1 才算真插入 —— `INSERT IGNORE` 命中重复键时是 0。
     *
     * 这个数只用于启动日志（「补上 N 条」），所以并发下的小偏差可以接受；
     * 但**不能**像 `ON DUPLICATE KEY UPDATE` 那样人人都是 1，
     * 那种日志在排查「默认值到底同步进去没有」时是有害的。
     */
    inserted += result.changes;
  }

  return { inserted };
}

export function createLandmarkStore(database: AppDatabase): LandmarkStore {
  /**
   * 进程内缓存。
   *
   * `null` 表示「还没加载过」，与「加载过但是空表」区分开 ——
   * 否则空表会导致每次匹配都重新查一次库。
   */
  let cache: CampusLandmark[] | null = null;
  let editableCache: EditableLandmark[] | null = null;

  async function load(): Promise<CampusLandmark[]> {
    const rows = (await database
      .prepare(
        `SELECT id, name, aliases, latitude, longitude, zone
           FROM landmarks
          WHERE deleted_at IS NULL`
      )
      .all()) as Array<{
      id: string;
      name: string;
      aliases: string;
      latitude: number;
      longitude: number;
      zone: string;
    }>;

    return rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      aliases: parseAliases(row.aliases),
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
      zone: String(row.zone)
    }));
  }

  async function loadEditable(): Promise<EditableLandmark[]> {
    const rows = (await database
      .prepare(
        `
        SELECT id, name, aliases, latitude, longitude, zone, source
        FROM landmarks
        WHERE deleted_at IS NULL
        ORDER BY zone, name
        `
      )
      .all()) as Array<{
      id: string;
      name: string;
      aliases: string;
      latitude: number;
      longitude: number;
      zone: string;
      source: string;
    }>;

    return rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      aliases: parseAliases(row.aliases),
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
      zone: String(row.zone),
      source: row.source === "admin" ? "admin" : "seed"
    }));
  }

  return {
    async list() {
      if (cache === null) {
        cache = await load();
      }
      return cache;
    },

    async listEditable() {
      if (editableCache === null) {
        editableCache = await loadEditable();
      }
      return editableCache;
    },

    async create(input) {
      const now = new Date().toISOString();
      await database
        .prepare(
          `
          INSERT INTO landmarks
            (id, name, aliases, latitude, longitude, zone, source, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'admin', ?, ?)
          `
        )
        .run(
          input.id,
          input.name,
          serializeAliases(input.aliases),
          input.latitude,
          input.longitude,
          input.zone,
          now,
          now
        );
      this.invalidate();
    },

    async update(id, input) {
      const now = new Date().toISOString();
      /*
       * 改过的一律记 source='admin'。
       *
       * 播种只按 id 判断「存不存在」，所以就算这里仍写 'seed'，
       * 管理员改过的值也不会被顶掉。记成 admin 是为了**可读性**：
       * 后台能一眼看出哪些是代码默认值、哪些是人改过的，
       * 排查「这个坐标是谁定的」时不用去翻源码。
       */
      const result = await database
        .prepare(
          `
          UPDATE landmarks
          SET name = ?, aliases = ?, latitude = ?, longitude = ?,
              zone = ?, source = 'admin', updated_at = ?
          WHERE id = ?
          `
        )
        .run(
          input.name,
          serializeAliases(input.aliases),
          input.latitude,
          input.longitude,
          input.zone,
          now,
          id
        );
      this.invalidate();
      return result.changes > 0;
    },

    async remove(id) {
      const now = new Date().toISOString();
      /*
       * 软删除，并且**已经是删除状态的行不改动**。
       *
       * `deleted_at IS NULL` 这个条件让重复删除返回 changes = 0，
       * 于是接口能如实报 404 而不是假装成功。若不加这个条件，
       * 再删一次会把墓碑时间刷新，看起来像刚刚删的 —— 排查时会误导。
       */
      const result = await database
        .prepare(
          "UPDATE landmarks SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL"
        )
        .run(now, id);
      this.invalidate();
      return result.changes > 0;
    },

    async restore(id) {
      const result = await database
        .prepare(
          // 只在确实处于删除状态时才恢复，避免把正常条目的 updated_at 刷掉。
          "UPDATE landmarks SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL"
        )
        .run(id);
      this.invalidate();
      return result.changes > 0;
    },

    invalidate() {
      cache = null;
      editableCache = null;
    }
  };
}
