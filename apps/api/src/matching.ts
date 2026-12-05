import { type GeoPoint, isUsableCoordinate, proximityTo } from "./geo.js";

export interface MatchableItem {
  id: string;
  type: "lost" | "found";
  title: string;
  category: string;
  location: string;
  occurredAt: string;
  description: string;
  /**
   * 可选坐标（gcj02）。缺失时所有空间逻辑自动降级为「不加成」，
   * 排序完全退化成纯文字匹配 —— 见 geo.ts 的设计说明。
   *
   * 注意：这不是建表时就必须有的字段。第三个产地可能是「字典根据地名
   * 估算出来的值」而不是实测值，所以在展示给用户时要标注来源，
   * 不能让用户以为那是精确定位（见 LandmarkSource）。
   */
  latitude?: number | null;
  longitude?: number | null;
}

/** 坐标的来源。决定前端能不能说「就在你附近」这种话。 */
export type LandmarkSource = "user" | "dictionary" | "none";

export interface MatchableItemWithSource extends MatchableItem {
  coordinateSource?: LandmarkSource;
}

export interface ScoredMatch<T extends MatchableItem> {
  item: T;
  score: number;
  reason: string;
}

const QUERY_WEIGHTS = {
  title: 42,
  description: 27,
  location: 20,
  category: 11
} as const;

/**
 * 从任一条目上取坐标，用于「相对于某点的邻近加成」。
 *
 * 坐标缺失或无效（含 (0,0) 的 null island）时返回 null，
 * 调用方据此跳过加成 —— 绝不能让无效坐标参与距离计算。
 */
function coordinateOf(item: MatchableItem): GeoPoint | null {
  if (!isUsableCoordinate(item)) return null;
  return {
    latitude: item.latitude as number,
    longitude: item.longitude as number
  };
}

/**
 * 计算「附近」加成倍率。
 *
 * `origin` 为 null 时恒为 1，这样不传这个参数的旧调用点行为完全不变。
 */
function nearBoost(origin: GeoPoint | null, item: MatchableItem): number {
  if (!origin) return 1;
  return proximityTo(origin, item).multiplier;
}

/**
 * 把邻近加成并入排序分。
 *
 * 加成作用在**最终分**上是刻意的：因为它是乘数，若作用在中间项上，
 * 不同字段的权重会扭曲加成幅度。作用在总分上，语义才是
 * 「同一个结果，离得近的排前面」。
 *
 * 归一化方式：把满分（100）作为上限，加成后超过 100 就压回 100。
 * 这样返回给前端的 score 仍然满足「0~100、越高越相关」的既有契约，
 * 前端不需要为空间功能改任何展示逻辑。
 */
function applyNearBoost(score: number, boost: number, max = 100): number {
  return Math.min(max, Math.round(score * boost));
}

function normalize(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("zh-CN")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function queryTokens(value: string): string[] {
  const normalized = value
    .normalize("NFKC")
    .toLocaleLowerCase("zh-CN");
  const rawTokens = normalized
    .split(/[^\p{L}\p{N}]+/u)
    .map(normalize)
    .filter(Boolean);
  const tokens = new Set<string>();

  for (const token of rawTokens) {
    tokens.add(token);
    const characters = Array.from(token);
    for (let index = 0; index < characters.length - 1; index += 1) {
      tokens.add(`${characters[index]}${characters[index + 1]}`);
    }
  }

  return [...tokens];
}

function ngrams(value: string, size = 2): string[] {
  const characters = Array.from(value);
  if (characters.length <= size) {
    return characters.length > 0 ? [characters.join("")] : [];
  }

  const grams: string[] = [];
  for (let index = 0; index <= characters.length - size; index += 1) {
    grams.push(characters.slice(index, index + size).join(""));
  }
  return grams;
}

function coverage(pieces: string[], haystack: string): number {
  if (pieces.length === 0) {
    return 0;
  }

  const present = pieces.filter((piece) => haystack.includes(piece)).length;
  return present / pieces.length;
}

function tokenCoverage(token: string, haystack: string): number {
  if (!token || !haystack) {
    return 0;
  }
  if (haystack.includes(token)) {
    return 1;
  }

  const gramScore = coverage([...new Set(ngrams(token))], haystack);
  const characterScore = coverage(
    [...new Set(Array.from(token))],
    haystack
  );
  return gramScore * 0.76 + characterScore * 0.24;
}

function fieldCoverage(query: string, tokens: string[], field: string): number {
  const normalizedField = normalize(field);
  if (!query || !normalizedField) {
    return 0;
  }
  if (normalizedField.includes(query)) {
    return 1;
  }
  if (tokens.length === 0) {
    return 0;
  }

  const tokenScore =
    tokens.reduce(
      (total, token) => total + tokenCoverage(token, normalizedField),
      0
    ) / tokens.length;
  const wholeQueryScore = tokenCoverage(query, normalizedField);
  return tokenScore * 0.72 + wholeQueryScore * 0.28;
}

function reasonFor(
  categoryExact: boolean,
  fieldScores: Record<keyof typeof QUERY_WEIGHTS, number>,
  category?: string
): string {
  const reasons: string[] = [];

  if (categoryExact) {
    reasons.push(category ? `类别同为“${category}”` : "类别相同");
  }
  if (fieldScores.title >= 0.34) {
    reasons.push("名称包含相近特征");
  }
  if (fieldScores.description >= 0.34) {
    reasons.push("描述线索相似");
  }
  if (fieldScores.location >= 0.42) {
    reasons.push("地点接近");
  }

  return reasons.slice(0, 2).join("、") || "少量文字特征相近";
}

export function rankFuzzySearch<T extends MatchableItem>(
  query: string,
  items: T[],
  limit = 60,
  /**
   * 可选的参照点。给了它，附近的条目会被轻微上浮（最多 +25%）。
   * 不传则行为与加空间功能之前完全一致 —— 这样搜索接口可以按需开启。
   */
  origin: GeoPoint | null = null
): Array<ScoredMatch<T>> {
  const normalizedQuery = normalize(query);
  const tokens = queryTokens(query);
  if (!normalizedQuery) {
    return [];
  }

  return items
    .map((item) => {
      const fieldScores = {
        title: fieldCoverage(normalizedQuery, tokens, item.title),
        description: fieldCoverage(
          normalizedQuery,
          tokens,
          item.description
        ),
        location: fieldCoverage(normalizedQuery, tokens, item.location),
        category: fieldCoverage(normalizedQuery, tokens, item.category)
      };
      const categoryExact =
        normalize(item.category) === normalizedQuery ||
        normalizedQuery.includes(normalize(item.category));
      const rawScore = Object.entries(fieldScores).reduce(
        (total, [field, value]) =>
          total + value * QUERY_WEIGHTS[field as keyof typeof QUERY_WEIGHTS],
        0
      );
      const score = applyNearBoost(
        Math.min(100, rawScore),
        nearBoost(origin, item)
      );

      return {
        item,
        score,
        reason: reasonFor(categoryExact, fieldScores, item.category)
      };
    })
    .filter((match) => match.score >= 14)
    .sort(
      (left, right) =>
        right.score - left.score ||
        new Date(right.item.occurredAt).getTime() -
          new Date(left.item.occurredAt).getTime()
    )
    .slice(0, limit);
}

function timeProximity(left: string, right: string): number {
  const difference = Math.abs(
    new Date(left).getTime() - new Date(right).getTime()
  );
  if (!Number.isFinite(difference)) {
    return 0;
  }
  const days = difference / 86_400_000;
  return Math.max(0, 1 - days / 14);
}

export function rankPossibleMatches<T extends MatchableItem>(
  source: MatchableItem,
  candidates: T[],
  limit = 20
): Array<ScoredMatch<T>> {
  const titleQuery = normalize(source.title);
  const titleTokens = queryTokens(source.title);
  const descriptionQuery = normalize(
    `${source.title} ${source.description}`
  );
  const descriptionTokens = queryTokens(
    `${source.title} ${source.description}`
  );
  const locationQuery = normalize(`${source.location} ${source.title}`);
  const locationTokens = queryTokens(
    `${source.location} ${source.title}`
  );

  /**
   * 配对场景的参照点就是**源条目自己**。
   *
   * 语义上很自然：丢了校园卡的人想看到的，是「离我丢卡的地方最近的招领」。
   * 这里不需要用户再传一次坐标 —— 坐标已经跟着条目存下来了。
   */
  const origin = coordinateOf(source);

  return candidates
    .filter(
      (candidate) =>
        candidate.id !== source.id && candidate.type !== source.type
    )
    .map((candidate) => {
      const fieldScores = {
        title: fieldCoverage(titleQuery, titleTokens, candidate.title),
        description: fieldCoverage(
          descriptionQuery,
          descriptionTokens,
          candidate.description
        ),
        location: fieldCoverage(
          locationQuery,
          locationTokens,
          candidate.location
        )
      };
      const categoryExact =
        normalize(candidate.category) === normalize(source.category);
      const score = applyNearBoost(
        Math.round(
          fieldScores.title * 34 +
            fieldScores.description * 30 +
            fieldScores.location * 16 +
            (categoryExact ? 10 : 0) +
            timeProximity(source.occurredAt, candidate.occurredAt) * 10
        ),
        nearBoost(origin, candidate)
      );

      return {
        item: candidate,
        score: Math.min(100, score),
        reason: reasonFor(
          categoryExact,
          {
            title: fieldScores.title,
            description: fieldScores.description,
            location: fieldScores.location,
            category: 0
          },
          candidate.category
        )
      };
    })
    .filter((match) => match.score >= 18)
    .sort(
      (left, right) =>
        right.score - left.score ||
        Math.abs(
          new Date(left.item.occurredAt).getTime() -
            new Date(source.occurredAt).getTime()
        ) -
          Math.abs(
            new Date(right.item.occurredAt).getTime() -
              new Date(source.occurredAt).getTime()
          )
    )
    .slice(0, limit);
}
