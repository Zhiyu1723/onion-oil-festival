import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { listItems } from "../api";
import { ItemCard } from "../components/ItemCard";
import type {
  AiMatchMetadata,
  ItemFilters,
  ItemSummary,
  MatchMode
} from "../types";
import { CATEGORIES } from "../utils";

const INITIAL_FILTERS: ItemFilters = {
  q: "",
  type: "",
  category: "",
  location: "",
  from: "",
  to: ""
};

const CAMPUS_LANDMARKS = [
  "二校门",
  "一教",
  "六教",
  "图书馆",
  "紫荆操场",
  "桃李园",
  "水木书院"
] as const;

export function HomePage() {
  const [filters, setFilters] = useState(INITIAL_FILTERS);
  const [items, setItems] = useState<ItemSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [aiLoading, setAiLoading] = useState(false);
  const [error, setError] = useState("");
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [matchMode, setMatchMode] = useState<MatchMode>("recent");
  const [aiMetadata, setAiMetadata] = useState<AiMatchMetadata | null>(null);
  const requestSequence = useRef(0);
  const debounceTimer = useRef<number | null>(null);

  const updateFilter = <K extends keyof ItemFilters>(
    key: K,
    value: ItemFilters[K]
  ) => {
    requestSequence.current += 1;
    setAiLoading(false);
    setFilters((current) => ({ ...current, [key]: value }));
    setMatchMode("recent");
    setAiMetadata(null);
  };

  const loadItems = useCallback(async () => {
    const requestId = ++requestSequence.current;
    setAiLoading(false);
    setLoading(true);
    setError("");
    try {
      const result = await listItems(filters);
      if (requestId !== requestSequence.current) {
        return;
      }
      setItems(result.items);
      setMatchMode(result.matchMode);
      setAiMetadata(result.ai);
    } catch (requestError) {
      if (requestId !== requestSequence.current) {
        return;
      }
      setError(
        requestError instanceof Error
          ? requestError.message
          : "信息加载失败"
      );
    } finally {
      if (requestId === requestSequence.current) {
        setLoading(false);
      }
    }
  }, [filters]);

  const runAiSearch = async () => {
    if (!filters.q.trim()) {
      return;
    }

    if (debounceTimer.current !== null) {
      window.clearTimeout(debounceTimer.current);
      debounceTimer.current = null;
    }
    const requestId = ++requestSequence.current;
    setAiLoading(true);
    setError("");
    try {
      const result = await listItems(filters, true);
      if (requestId !== requestSequence.current) {
        return;
      }
      setItems(result.items);
      setMatchMode(result.matchMode);
      setAiMetadata(result.ai);
    } catch (requestError) {
      if (requestId !== requestSequence.current) {
        return;
      }
      setError(
        requestError instanceof Error
          ? requestError.message
          : "AI 搜索没有完成"
      );
    } finally {
      if (requestId === requestSequence.current) {
        setAiLoading(false);
      }
    }
  };

  useEffect(() => {
    debounceTimer.current = window.setTimeout(() => {
      debounceTimer.current = null;
      void loadItems();
    }, 220);
    return () => {
      if (debounceTimer.current !== null) {
        window.clearTimeout(debounceTimer.current);
        debounceTimer.current = null;
      }
    };
  }, [loadItems]);

  const hasFilters = Object.values(filters).some(Boolean);
  const resetFilters = () => {
    requestSequence.current += 1;
    setAiLoading(false);
    setFilters(INITIAL_FILTERS);
    setMatchMode("recent");
    setAiMetadata(null);
  };

  return (
    <>
      <section className="hero" data-layout="hero">
        <svg
          className="hero-arch-motif"
          viewBox="0 0 640 280"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M36 272H604M62 272V112H164V272M164 90H476M184 272V118M456 272V118M476 272V112H578V272"
            stroke="currentColor"
            strokeWidth="2.2"
          />
          <path
            d="M236 272V186C236 138 274 106 320 106C366 106 404 138 404 186V272"
            stroke="currentColor"
            strokeWidth="2.2"
          />
          <path
            d="M84 272V208C84 184 98 170 113 170C128 170 142 184 142 208V272M498 272V208C498 184 512 170 527 170C542 170 556 184 556 208V272"
            stroke="currentColor"
            strokeWidth="1.8"
          />
          <path
            d="M206 106V72H434V106M248 72V44H392V72M284 44C298 24 342 24 356 44"
            stroke="currentColor"
            strokeWidth="2"
          />
          <rect
            x="278"
            y="82"
            width="84"
            height="18"
            rx="3"
            stroke="currentColor"
            strokeWidth="1.6"
          />
        </svg>
        <div className="shell hero-grid">
          <div className="hero-copy">
            <p className="eyebrow eyebrow--academy">
              <span className="academy-glyph">
                <img src="/tsinghua-crest.png" alt="" aria-hidden="true" />
                清华大学 · 水木书院
              </span>
              <span>从游节 · 校园失物招领信息板</span>
            </p>
            <h1 aria-label="“宝贝回家”——沐沐寻物">
              “宝贝回家”
              <br />
              <span className="hero-name-secondary">沐沐寻物</span>
            </h1>
            <p className="hero-lead" data-role="hero-subtext">
              水木清华，守望相助。把分散的寻物与招领信息集中到一张公开信息板，留下一条清晰线索，让下一位看见的人更容易回应。
            </p>
            <div className="hero-actions">
              <Link className="button button--primary" to="/publish">
                发布一条信息
                <svg
                  className="inline-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <path d="M5 12h14M13 6l6 6-6 6" />
                </svg>
              </Link>
              <a className="text-link" href="#notice-board">
                先看看信息板
              </a>
            </div>
          </div>

          <div className="hero-visual">
            <div className="hero-poster" aria-label="平台说明">
              <div className="poster-tab poster-tab--lost">
                <span>寻</span>
                <p>丢了东西</p>
                <small>说明线索与遗失地点</small>
              </div>
              <div className="poster-seam" aria-hidden="true" />
              <div className="poster-tab poster-tab--found">
                <span>招</span>
                <p>拾到东西</p>
                <small>描述特征并等待回应</small>
              </div>
              <p className="poster-note">
                <span className="poster-school">
                  清华大学水木书院 · 沐沐寻物
                </span>
                联系方式默认隐藏 · 由发布者查看申请后联系
              </p>
            </div>
            <figure className="hero-mascot">
              <img
                src="/mascot-mumu.png"
                alt="抱着篮球的沐沐寻物吉祥物"
                width="436"
                height="366"
              />
            </figure>
          </div>
        </div>
      </section>

      <section
        className="board-section"
        id="notice-board"
        data-layout="grid"
      >
        <div className="shell">
          <div className="section-heading">
            <div>
              <p className="eyebrow">公开信息板</p>
              <h2>正在等待回应的信息</h2>
            </div>
            <p className="section-count" aria-live="polite">
              {loading ? "正在整理" : `找到 ${items.length} 条`}
            </p>
          </div>

          <div className="search-panel">
            <div className="search-main">
              <label className="search-field">
                <span className="sr-only">关键词</span>
                <span className="search-mark" aria-hidden="true">
                  检
                </span>
                <input
                  type="search"
                  value={filters.q}
                  onChange={(event) => updateFilter("q", event.target.value)}
                  placeholder="搜索物品名称、描述或地点"
                />
              </label>
              <div className="search-actions">
                <button
                  className="button button--ai"
                  type="button"
                  disabled={!filters.q.trim() || aiLoading}
                  title={
                    filters.q.trim()
                      ? "让 AI 按语义重新理解这次搜索"
                      : "请先输入关键词"
                  }
                  onClick={runAiSearch}
                >
                  <span className="ai-mark" aria-hidden="true">
                    AI
                  </span>
                  {aiLoading ? "正在理解…" : "AI 语义搜索"}
                </button>
                <button
                  className="button button--ink filter-toggle"
                  type="button"
                  aria-expanded={showMoreFilters}
                  onClick={() => setShowMoreFilters((current) => !current)}
                >
                  更多筛选
                </button>
              </div>
            </div>

            <div className="search-controls-row">
              <div className="type-switch" aria-label="信息类型">
                <button
                  type="button"
                  className={!filters.type ? "is-active" : ""}
                  onClick={() => updateFilter("type", "")}
                >
                  全部
                </button>
                <button
                  type="button"
                  className={filters.type === "lost" ? "is-active" : ""}
                  onClick={() => updateFilter("type", "lost")}
                >
                  寻物
                </button>
                <button
                  type="button"
                  className={filters.type === "found" ? "is-active" : ""}
                  onClick={() => updateFilter("type", "found")}
                >
                  招领
                </button>
              </div>

              <div className="landmark-chips" aria-label="清华校园常去地点快筛">
                <span className="landmark-chips__label">清华地点</span>
                {CAMPUS_LANDMARKS.map((landmark) => {
                  const active = filters.location === landmark;
                  return (
                    <button
                      key={landmark}
                      type="button"
                      className={`landmark-chip ${active ? "is-active" : ""}`}
                      aria-pressed={active}
                      onClick={() =>
                        updateFilter("location", active ? "" : landmark)
                      }
                    >
                      {landmark}
                    </button>
                  );
                })}
              </div>
            </div>

            {showMoreFilters && (
              <div className="advanced-filters">
                <label>
                  <span>物品类别</span>
                  <select
                    value={filters.category}
                    onChange={(event) =>
                      updateFilter("category", event.target.value)
                    }
                  >
                    <option value="">全部类别</option>
                    {CATEGORIES.map((category) => (
                      <option value={category} key={category}>
                        {category}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>地点</span>
                  <input
                    value={filters.location}
                    onChange={(event) =>
                      updateFilter("location", event.target.value)
                    }
                    placeholder="例如：图书馆"
                  />
                </label>
                <label>
                  <span>从</span>
                  <input
                    type="date"
                    value={filters.from}
                    onChange={(event) => updateFilter("from", event.target.value)}
                  />
                </label>
                <label>
                  <span>到</span>
                  <input
                    type="date"
                    value={filters.to}
                    onChange={(event) => updateFilter("to", event.target.value)}
                  />
                </label>
                {hasFilters && (
                  <button
                    className="text-button advanced-reset"
                    type="button"
                    onClick={resetFilters}
                  >
                    清除全部筛选
                  </button>
                )}
              </div>
            )}

            {filters.q.trim() &&
              (matchMode === "ai" || matchMode === "fuzzy") && (
                <div
                  className={`search-context search-context--${matchMode}`}
                  aria-live="polite"
                >
                  <span className="match-source-pill">
                    {matchMode === "ai" ? "AI 语义匹配" : "本地模糊匹配"}
                  </span>
                  <p>
                    {aiMetadata?.message ??
                      (matchMode === "ai"
                        ? "已按语义相关性排序"
                        : "已覆盖近似用词和非连续关键词")}
                  </p>
                </div>
              )}
          </div>

          {error && (
            <div className="notice notice--error" role="alert">
              <span>{error}</span>
              <button type="button" onClick={() => loadItems()}>
                重试
              </button>
            </div>
          )}

          {loading ? (
            <div className="ticket-grid" aria-label="正在加载信息">
              {[0, 1, 2, 3].map((item) => (
                <div className="ticket-skeleton" key={item} aria-hidden="true" />
              ))}
            </div>
          ) : items.length > 0 ? (
            <div className="ticket-grid">
              {items.map((item) => (
                <ItemCard item={item} key={item.id} />
              ))}
            </div>
          ) : (
            <div className="empty-state">
              <span aria-hidden="true">空</span>
              <h3>暂时没有匹配的信息</h3>
              <p>换一个关键词或清除筛选。如果你正好拾到或遗失了物品，也可以直接发布。</p>
              <Link className="button button--primary" to="/publish">
                发布一条信息
              </Link>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
