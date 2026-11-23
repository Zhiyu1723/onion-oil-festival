export interface MatchableItem {
  id: string;
  type: "lost" | "found";
  title: string;
  category: string;
  location: string;
  occurredAt: string;
  description: string;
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
  limit = 60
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
      const score = Math.min(100, Math.round(rawScore));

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
      const score = Math.round(
        fieldScores.title * 34 +
          fieldScores.description * 30 +
          fieldScores.location * 16 +
          (categoryExact ? 10 : 0) +
          timeProximity(source.occurredAt, candidate.occurredAt) * 10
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
