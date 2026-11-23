import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  closeItem,
  getMyClaims,
  getMyItems,
  markClaimContacted
} from "../api";
import type { MyClaim, OwnerItem } from "../types";
import {
  claimStatusLabel,
  formatDateTime,
  statusLabel,
  typeLabel
} from "../utils";

type Tab = "items" | "claims";

export function DashboardPage() {
  const [tab, setTab] = useState<Tab>("items");
  const [items, setItems] = useState<OwnerItem[]>([]);
  const [claims, setClaims] = useState<MyClaim[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [ownItems, ownClaims] = await Promise.all([
        getMyItems(),
        getMyClaims()
      ]);
      setItems(ownItems.items);
      setClaims(ownClaims.claims);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "记录加载失败"
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleContacted = async (claimId: string) => {
    setBusyId(claimId);
    setError("");
    try {
      await markClaimContacted(claimId);
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "状态更新失败"
      );
    } finally {
      setBusyId("");
    }
  };

  const handleClose = async (itemId: string) => {
    if (!window.confirm("关闭后，这条信息将从默认检索结果中移除。确认关闭吗？")) {
      return;
    }
    setBusyId(itemId);
    setError("");
    try {
      await closeItem(itemId);
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "关闭失败"
      );
    } finally {
      setBusyId("");
    }
  };

  return (
    <div className="shell page-shell dashboard-page">
      <div className="dashboard-heading">
        <div>
          <p className="eyebrow">只在此设备可见</p>
          <h1>我的记录</h1>
          <p>
            管理自己发布的信息，查看收到的申请，或追踪你提交过的认领申请。
          </p>
        </div>
        <Link className="button button--primary" to="/publish">
          发布新信息
        </Link>
      </div>

      <div className="dashboard-tabs" role="tablist" aria-label="记录类型">
        <button
          role="tab"
          aria-selected={tab === "items"}
          className={tab === "items" ? "is-active" : ""}
          onClick={() => setTab("items")}
        >
          我发布的
          <span>{items.length}</span>
        </button>
        <button
          role="tab"
          aria-selected={tab === "claims"}
          className={tab === "claims" ? "is-active" : ""}
          onClick={() => setTab("claims")}
        >
          我申请的
          <span>{claims.length}</span>
        </button>
      </div>

      {error && (
        <div className="notice notice--error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => void load()}>
            重试
          </button>
        </div>
      )}

      {loading ? (
        <div className="management-skeleton" aria-label="正在加载记录" />
      ) : tab === "items" ? (
        items.length ? (
          <div className="management-list">
            {items.map((item) => (
              <article className="management-card" key={item.id}>
                <div className="management-card-head">
                  <div>
                    <p className="ticket-kicker">
                      {typeLabel(item.type)} · {item.category}
                    </p>
                    <h2>
                      <Link to={`/items/${item.id}`}>{item.title}</Link>
                    </h2>
                    <p>
                      {item.location} · {formatDateTime(item.occurredAt)}
                    </p>
                  </div>
                  <span className={`status-badge status-badge--${item.status}`}>
                    {statusLabel(item.status)}
                  </span>
                </div>

                <div className="claim-divider">
                  <span>收到的认领申请 · {item.claims.length}</span>
                </div>

                {item.claims.length ? (
                  <div className="claim-list">
                    {item.claims.map((claim) => (
                      <div className="claim-item" key={claim.id}>
                        <div className="claim-item-copy">
                          <p>{claim.description}</p>
                          <dl>
                            <div>
                              <dt>申请人联系方式</dt>
                              <dd>{claim.contact}</dd>
                            </div>
                            <div>
                              <dt>提交时间</dt>
                              <dd>{formatDateTime(claim.createdAt)}</dd>
                            </div>
                          </dl>
                        </div>
                        <div className="claim-item-actions">
                          <span
                            className={`mini-status mini-status--${claim.status}`}
                          >
                            {claimStatusLabel(claim.status)}
                          </span>
                          {claim.status === "pending" && (
                            <button
                              className="button button--small button--ink"
                              type="button"
                              disabled={busyId === claim.id}
                              onClick={() => void handleContacted(claim.id)}
                            >
                              标记已联系
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="management-empty-copy">
                    暂时没有申请。公开信息仍会出现在检索结果中。
                  </p>
                )}

                <div className="management-actions">
                  <Link className="text-link" to={`/items/${item.id}`}>
                    查看公开详情
                  </Link>
                  {item.status !== "closed" && (
                    <button
                      className="text-button text-button--danger"
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleClose(item.id)}
                    >
                      关闭信息
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <span aria-hidden="true">未</span>
            <h2>还没有发布过信息</h2>
            <p>发布寻物或招领信息后，收到的认领申请会显示在这里。</p>
            <Link className="button button--primary" to="/publish">
              发布第一条信息
            </Link>
          </div>
        )
      ) : claims.length ? (
        <div className="claim-history">
          {claims.map((claim) => (
            <article className="history-card" key={claim.id}>
              <div>
                <p className="ticket-kicker">
                  {typeLabel(claim.itemType)} · {claim.itemLocation}
                </p>
                <h2>
                  <Link to={`/items/${claim.itemId}`}>{claim.itemTitle}</Link>
                </h2>
                <p className="history-description">{claim.description}</p>
                <small>提交于 {formatDateTime(claim.createdAt)}</small>
              </div>
              <div className="history-status">
                <span className={`mini-status mini-status--${claim.status}`}>
                  {claimStatusLabel(claim.status)}
                </span>
                <span
                  className={`status-badge status-badge--${claim.itemStatus}`}
                >
                  信息{statusLabel(claim.itemStatus)}
                </span>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="empty-state">
          <span aria-hidden="true">待</span>
          <h2>还没有提交过申请</h2>
          <p>在信息详情页填写物品特征和联系方式后，可以在这里查看处理状态。</p>
          <Link className="button button--primary" to="/">
            去信息板看看
          </Link>
        </div>
      )}

      <p className="device-note">
        当前使用浏览器内生成的临时身份。清除浏览器数据或更换设备后，原记录将无法找回。
      </p>
    </div>
  );
}
