import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { createClaim, getItem, getMatches } from "../api";
import type {
  AiMatchMetadata,
  ItemDetail,
  ItemMatchesResponse,
  ItemSummary
} from "../types";
import {
  formatDateTime,
  formatShortDate,
  statusLabel,
  typeGlyph,
  typeLabel
} from "../utils";

export function ItemDetailPage() {
  const { id } = useParams();
  const [item, setItem] = useState<ItemDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [claimDescription, setClaimDescription] = useState("");
  const [claimContact, setClaimContact] = useState("");
  const [claimError, setClaimError] = useState("");
  const [claimSuccess, setClaimSuccess] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [matches, setMatches] = useState<ItemSummary[]>([]);
  const [matchesLoading, setMatchesLoading] = useState(true);
  const [matchesMeta, setMatchesMeta] = useState<AiMatchMetadata | null>(
    null
  );
  const [matchesMode, setMatchesMode] =
    useState<ItemMatchesResponse["matchMode"]>("fuzzy");
  const [matchesError, setMatchesError] = useState("");

  useEffect(() => {
    if (!id) {
      setError("信息编号缺失");
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    getItem(id)
      .then((result) => {
        if (!cancelled) {
          setItem(result);
          setError("");
        }
      })
      .catch((requestError) => {
        if (!cancelled) {
          setError(
            requestError instanceof Error
              ? requestError.message
              : "信息加载失败"
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [id]);

  useEffect(() => {
    if (!id) {
      setMatchesLoading(false);
      return;
    }

    let cancelled = false;
    setMatches([]);
    setMatchesLoading(true);
    setMatchesError("");
    setMatchesMeta(null);

    getMatches(id)
      .then((result) => {
        if (!cancelled) {
          setMatches(result.items);
          setMatchesMode(result.matchMode);
          setMatchesMeta(result.ai);
        }
      })
      .catch((requestError) => {
        if (!cancelled) {
          setMatchesError(
            requestError instanceof Error
              ? requestError.message
              : "可能相关的信息暂时没有加载出来"
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setMatchesLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [id]);

  const handleClaim = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!item) {
      return;
    }
    setSubmitting(true);
    setClaimError("");
    try {
      await createClaim(item.id, claimDescription, claimContact);
      setClaimSuccess(true);
      setClaimDescription("");
      setClaimContact("");
      setItem((current) =>
        current
          ? {
              ...current,
              status: current.status === "open" ? "contacted" : current.status,
              claimCount: current.claimCount + 1
            }
          : current
      );
    } catch (requestError) {
      setClaimError(
        requestError instanceof Error
          ? requestError.message
          : "申请没有提交成功"
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="shell page-shell">
        <div className="detail-skeleton" aria-label="正在加载信息" />
      </div>
    );
  }

  if (error || !item) {
    return (
      <div className="shell page-shell">
        <div className="empty-state empty-state--compact">
          <span aria-hidden="true">?</span>
          <h1>这条信息没有打开</h1>
          <p>{error || "信息可能已经不存在。"}</p>
          <Link className="button button--primary" to="/">
            返回信息板
          </Link>
        </div>
      </div>
    );
  }

  const canClaim = !item.isOwner && item.status !== "closed";

  return (
    <div className={`shell page-shell detail-page detail-page--${item.type}`}>
      <nav
        className="crumbs"
        aria-label="面包屑"
        data-role="nav"
        data-height-px="24"
        data-single-line="true"
      >
        <Link to="/">信息板</Link>
        <span aria-hidden="true">/</span>
        <span>{typeLabel(item.type)}</span>
      </nav>

      <article className="detail-layout">
        <div className="detail-visual">
          {item.images[0] ? (
            <img src={item.images[0]} alt={`${item.title}的参考图片`} />
          ) : (
            <div className="detail-placeholder" aria-label="暂无图片">
              <span aria-hidden="true">{typeGlyph(item.type)}</span>
              <p>{item.category}</p>
            </div>
          )}
          <div className="detail-stamp" aria-hidden="true">
            {typeLabel(item.type)}
          </div>
        </div>

        <div className="detail-content">
          <div className="detail-heading">
            <p className="eyebrow">
              {item.type === "lost" ? "正在寻找" : "等待认领"} ·{" "}
              {item.category}
            </p>
            <div className="detail-title-row">
              <h1>{item.title}</h1>
              <span className={`status-badge status-badge--${item.status}`}>
                {statusLabel(item.status)}
              </span>
            </div>
          </div>

          <dl className="detail-facts">
            <div>
              <dt>地点</dt>
              <dd>{item.location}</dd>
            </div>
            <div>
              <dt>{item.type === "lost" ? "遗失时间" : "拾获时间"}</dt>
              <dd>{formatDateTime(item.occurredAt)}</dd>
            </div>
            <div>
              <dt>发布状态</dt>
              <dd>{item.claimCount} 条认领申请</dd>
            </div>
          </dl>

          <section className="description-block">
            <h2>物品与线索</h2>
            <p>{item.description}</p>
          </section>

          <div className="privacy-note">
            <span aria-hidden="true">隐</span>
            <div>
              <strong>联系方式默认隐藏</strong>
              <p>
                平台不在公开页面展示完整联系方式。提交申请后，由发布者查看申请并主动联系。
              </p>
            </div>
          </div>

          <section
            className="related-matches"
            aria-labelledby="related-matches-title"
          >
            <div className="related-matches-head">
              <div>
                <p className="eyebrow">自动匹配</p>
                <h2 id="related-matches-title">可能相关</h2>
              </div>
              <span className="match-source-pill">
                {matchesMode === "ai" ? "AI 语义匹配" : "本地模糊匹配"}
              </span>
            </div>
            <p className="related-matches-note">
              {matchesMeta?.message ??
                "根据标题、描述、类别、地点与时间推荐，仅供参考，不代表已确认归属。"}
            </p>

            {matchesLoading ? (
              <div className="match-list" aria-label="正在查找相关信息">
                {[0, 1].map((item) => (
                  <div
                    className="match-card-skeleton"
                    key={item}
                    aria-hidden="true"
                  />
                ))}
              </div>
            ) : matchesError ? (
              <p className="match-empty" role="status">
                {matchesError}。这不影响查看信息和提交申请。
              </p>
            ) : matches.length > 0 ? (
              <div className="match-list">
                {matches.map((match) => (
                  <Link
                    className={`match-card match-card--${match.type}`}
                    to={`/items/${match.id}`}
                    key={match.id}
                  >
                    <span className="match-card-glyph" aria-hidden="true">
                      {typeGlyph(match.type)}
                    </span>
                    <div className="match-card-body">
                      <p className="match-card-kicker">
                        {typeLabel(match.type)} · {match.category} ·{" "}
                        {formatShortDate(match.occurredAt)}
                      </p>
                      <h3>{match.title}</h3>
                      <p className="match-card-location">{match.location}</p>
                      {match.matchReason && (
                        <p className="match-card-reason">
                          {match.matchReason}
                        </p>
                      )}
                    </div>
                    {typeof match.relevanceScore === "number" && (
                      <span className="match-card-score">
                        {match.relevanceScore}% 相关
                      </span>
                    )}
                  </Link>
                ))}
              </div>
            ) : (
              <p className="match-empty">
                暂时没有发现明显相关的信息。新信息发布后，可以再回来看看。
              </p>
            )}

            <p className="related-matches-disclaimer">
              自动匹配只整理公开线索，不判断物品归属，也不代替发布者与申请人的线下确认。
            </p>
          </section>

          {item.isOwner && (
            <div className="owner-callout">
              <div>
                <strong>这是你发布的信息</strong>
                <p>前往“我的记录”查看申请、联系申请人或关闭信息。</p>
              </div>
              <Link className="button button--ink" to="/me">
                管理这条信息
              </Link>
            </div>
          )}

          {canClaim && (
            <section className="claim-panel" id="claim">
              <div className="claim-panel-heading">
                <p className="eyebrow">回应这条信息</p>
                <h2>{item.type === "lost" ? "我拾到了它" : "这是我丢的"}</h2>
                <p>
                  写清只有物主或拾获者才知道的细节。发布者会根据申请中的联系方式与你联系。
                </p>
              </div>

              {claimSuccess ? (
                <div className="notice notice--success" role="status">
                  <strong>申请已送达。</strong>
                  <span>请在“我的记录”中查看后续状态。</span>
                  <Link to="/me">查看我的申请</Link>
                </div>
              ) : (
                <form className="form-stack" onSubmit={handleClaim}>
                  <label>
                    <span>物品特征与说明</span>
                    <textarea
                      required
                      minLength={8}
                      maxLength={500}
                      rows={4}
                      value={claimDescription}
                      onChange={(event) =>
                        setClaimDescription(event.target.value)
                      }
                      placeholder="例如：卡包背面有一道浅划痕，内有一张公交卡……"
                    />
                    <small>{claimDescription.length} / 500</small>
                  </label>
                  <label>
                    <span>你的联系方式</span>
                    <input
                      required
                      minLength={3}
                      maxLength={100}
                      value={claimContact}
                      onChange={(event) => setClaimContact(event.target.value)}
                      placeholder="手机号、微信号或邮箱"
                    />
                    <small>只对这条信息的发布者可见。</small>
                  </label>
                  {claimError && (
                    <p className="form-error" role="alert">
                      {claimError}
                    </p>
                  )}
                  <button
                    className="button button--primary"
                    type="submit"
                    disabled={submitting}
                  >
                    {submitting ? "正在提交…" : "提交认领申请"}
                  </button>
                </form>
              )}
            </section>
          )}
        </div>
      </article>
    </div>
  );
}
