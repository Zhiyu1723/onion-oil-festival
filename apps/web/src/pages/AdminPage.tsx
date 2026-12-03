import { useCallback, useEffect, useMemo, useState } from "react";
import "../admin.css";
import {
  AdminApiError,
  adminExportUrl,
  clearAdminToken,
  deleteAdminItem,
  getAdminItem,
  getAdminStats,
  getAdminToken,
  getAdminStatus,
  listAdminClaims,
  listAdminItems,
  loginAdmin,
  markAdminClaimContacted,
  setAdminItemStatus,
  setAdminToken,
  updateAdminItem
} from "../admin-api";
import type {
  AdminClaim,
  AdminFilters,
  AdminItemDetail,
  AdminItemInput,
  AdminItemRow,
  AdminStats
} from "../admin-types";
import { CATEGORIES, formatDateTime, statusLabel, toDateTimeLocal, typeLabel } from "../utils";

type Tab = "items" | "claims";

/** 判断错误是否为「口令无效/过期」，用于统一退回登录页。 */
function isAuthError(error: unknown): boolean {
  return (
    error instanceof AdminApiError &&
    (error.status === 401 || error.code === "ADMIN_UNAUTHORIZED")
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "操作没有完成";
}

const EMPTY_FILTERS: AdminFilters = { q: "", type: "", status: "" };

export function AdminPage() {
  // configured=服务端是否配了口令；token=本地是否已有口令。
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [ready, setReady] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  const [tab, setTab] = useState<Tab>("items");
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [items, setItems] = useState<AdminItemRow[]>([]);
  const [claims, setClaims] = useState<AdminClaim[]>([]);
  const [filters, setFilters] = useState<AdminFilters>(EMPTY_FILTERS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [detail, setDetail] = useState<AdminItemDetail | null>(null);

  /** 统一处理「口令失效」：清掉本地口令并回到登录页。 */
  const handleError = useCallback((cause: unknown) => {
    if (isAuthError(cause)) {
      clearAdminToken();
      setReady(false);
      setLoginError("管理口令已失效，请重新输入");
      return;
    }
    setError(errorText(cause));
  }, []);

  // 首次进入：先问服务端是否启用了管理页，再决定是否直接加载数据。
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const status = await getAdminStatus();
        if (cancelled) return;
        setConfigured(status.configured);
        if (status.configured && getAdminToken()) {
          setReady(true);
        }
      } catch (cause) {
        if (!cancelled) {
          setConfigured(false);
          setLoginError(errorText(cause));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [nextStats, nextItems, nextClaims] = await Promise.all([
        getAdminStats(),
        listAdminItems(filters),
        listAdminClaims()
      ]);
      setStats(nextStats);
      setItems(nextItems.items);
      setClaims(nextClaims.claims);
    } catch (cause) {
      handleError(cause);
    } finally {
      setLoading(false);
    }
  }, [filters, handleError]);

  useEffect(() => {
    if (ready) {
      void loadAll();
    }
  }, [ready, loadAll]);

  async function submitLogin(event: React.FormEvent) {
    event.preventDefault();
    setLoggingIn(true);
    setLoginError("");
    try {
      await loginAdmin(tokenInput.trim());
      setAdminToken(tokenInput.trim());
      setTokenInput("");
      setReady(true);
    } catch (cause) {
      setLoginError(errorText(cause));
    } finally {
      setLoggingIn(false);
    }
  }

  /** 包一层：把「口令失效」与普通错误分开，并在成功后刷新。 */
  async function run(action: () => Promise<void>, successText: string) {
    setError("");
    setNotice("");
    try {
      await action();
      setNotice(successText);
      await loadAll();
    } catch (cause) {
      handleError(cause);
    }
  }

  async function openDetail(id: string) {
    setError("");
    try {
      setDetail(await getAdminItem(id));
    } catch (cause) {
      handleError(cause);
    }
  }

  async function saveDetail(input: AdminItemInput) {
    if (!detail) return;
    await run(
      async () => {
        await updateAdminItem(detail.id, input);
        setDetail(null);
      },
      "已保存修改"
    );
  }

  function logout() {
    clearAdminToken();
    setReady(false);
    setStats(null);
    setItems([]);
    setClaims([]);
    setDetail(null);
  }

  const pendingClaims = useMemo(
    () => claims.filter((claim) => claim.status !== "contacted").length,
    [claims]
  );

  if (ready && configured) {
    return (
      <AdminDashboard
        tab={tab}
        setTab={setTab}
        stats={stats}
        items={items}
        claims={claims}
        pendingClaims={pendingClaims}
        filters={filters}
        setFilters={setFilters}
        loading={loading}
        error={error}
        notice={notice}
        detail={detail}
        onOpenDetail={openDetail}
        onCloseDetail={() => setDetail(null)}
        onSaveDetail={saveDetail}
        onReload={() => void loadAll()}
        onLogout={logout}
        run={run}
      />
    );
  }

  return (
    <LoginScreen
      configured={configured}
      tokenInput={tokenInput}
      setTokenInput={setTokenInput}
      onSubmit={submitLogin}
      loggingIn={loggingIn}
      error={loginError}
    />
  );
}

/* ------------------------------------------------------------------ */
/* 登录                                                                */
/* ------------------------------------------------------------------ */

function LoginScreen({
  configured,
  tokenInput,
  setTokenInput,
  onSubmit,
  loggingIn,
  error
}: {
  configured: boolean | null;
  tokenInput: string;
  setTokenInput: (value: string) => void;
  onSubmit: (event: React.FormEvent) => void;
  loggingIn: boolean;
  error: string;
}) {
  return (
    <section className="admin-login">
      <h1 className="admin-login__title">管理后台</h1>
      <p className="admin-login__hint">
        这里是失物招领的运营管理入口，可以查看、编辑、关闭和删除全部发布信息。
      </p>

      {configured === false ? (
        <div className="admin-alert admin-alert--warn">
          <strong>服务端还没有配置管理口令</strong>
          <p>
            在项目根目录的 <code>.env</code> 里加上一行{" "}
            <code>ADMIN_TOKEN=&lt;你的口令&gt;</code>（至少 8 位），然后重启后端服务。
            可以用 <code>npm run admin:token</code> 生成一个随机口令。
          </p>
        </div>
      ) : (
        <form className="admin-login__form" onSubmit={onSubmit}>
          <label className="admin-field">
            <span className="admin-field__label">管理口令</span>
            <input
              type="password"
              className="admin-input"
              value={tokenInput}
              onChange={(event) => setTokenInput(event.target.value)}
              placeholder="请输入 ADMIN_TOKEN"
              autoComplete="current-password"
            />
          </label>
          {error ? <p className="admin-alert admin-alert--error">{error}</p> : null}
          <button
            type="submit"
            className="admin-button admin-button--primary"
            disabled={loggingIn || !tokenInput.trim()}
          >
            {loggingIn ? "正在验证…" : "进入管理后台"}
          </button>
        </form>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 主体                                                                */
/* ------------------------------------------------------------------ */

function AdminDashboard({
  tab,
  setTab,
  stats,
  items,
  claims,
  pendingClaims,
  filters,
  setFilters,
  loading,
  error,
  notice,
  detail,
  onOpenDetail,
  onCloseDetail,
  onSaveDetail,
  onReload,
  onLogout,
  run
}: {
  tab: Tab;
  setTab: (tab: Tab) => void;
  stats: AdminStats | null;
  items: AdminItemRow[];
  claims: AdminClaim[];
  pendingClaims: number;
  filters: AdminFilters;
  setFilters: (filters: AdminFilters) => void;
  loading: boolean;
  error: string;
  notice: string;
  detail: AdminItemDetail | null;
  onOpenDetail: (id: string) => void;
  onCloseDetail: () => void;
  onSaveDetail: (input: AdminItemInput) => Promise<void>;
  onReload: () => void;
  onLogout: () => void;
  run: (action: () => Promise<void>, successText: string) => Promise<void>;
}) {
  return (
    <div className="admin">
      <header className="admin-header">
        <div>
          <p className="admin-header__eyebrow">水木书院 · 失物招领</p>
          <h1 className="admin-header__title">管理后台</h1>
        </div>
        <div className="admin-header__actions">
          <a className="admin-button" href={adminExportUrl()} download>
            导出 CSV
          </a>
          <button type="button" className="admin-button" onClick={onReload}>
            刷新
          </button>
          <button type="button" className="admin-button" onClick={onLogout}>
            退出
          </button>
        </div>
      </header>

      {error ? <p className="admin-alert admin-alert--error">{error}</p> : null}
      {notice ? <p className="admin-alert admin-alert--ok">{notice}</p> : null}

      <StatsPanel stats={stats} pendingClaims={pendingClaims} />

      <nav className="admin-tabs">
        <button
          type="button"
          className={`admin-tab${tab === "items" ? " is-active" : ""}`}
          onClick={() => setTab("items")}
        >
          发布信息 <span className="admin-tab__count">{stats?.items.total ?? 0}</span>
        </button>
        <button
          type="button"
          className={`admin-tab${tab === "claims" ? " is-active" : ""}`}
          onClick={() => setTab("claims")}
        >
          认领申请 <span className="admin-tab__count">{claims.length}</span>
          {pendingClaims > 0 ? (
            <span className="admin-tab__badge">{pendingClaims} 待处理</span>
          ) : null}
        </button>
      </nav>

      {tab === "items" ? (
        <ItemsPanel
          items={items}
          filters={filters}
          setFilters={setFilters}
          loading={loading}
          onOpenDetail={onOpenDetail}
          run={run}
        />
      ) : (
        <ClaimsPanel claims={claims} run={run} />
      )}

      {detail ? (
        <EditDialog
          detail={detail}
          onClose={onCloseDetail}
          onSave={onSaveDetail}
        />
      ) : null}
    </div>
  );
}

function StatsPanel({
  stats,
  pendingClaims
}: {
  stats: AdminStats | null;
  pendingClaims: number;
}) {
  if (!stats) {
    return <p className="admin-muted">正在读取统计…</p>;
  }

  const cards = [
    { label: "全部信息", value: stats.items.total },
    { label: "寻找中", value: stats.items.open },
    { label: "已联系", value: stats.items.contacted },
    { label: "已关闭", value: stats.items.closed },
    { label: "寻物", value: stats.items.lost },
    { label: "招领", value: stats.items.found },
    { label: "认领申请", value: stats.claims.total },
    { label: "待处理认领", value: pendingClaims, warn: pendingClaims > 0 }
  ];

  return (
    <section className="admin-stats">
      {cards.map((card) => (
        <div
          key={card.label}
          className={`admin-stat${card.warn ? " admin-stat--warn" : ""}`}
        >
          <span className="admin-stat__value">{card.value}</span>
          <span className="admin-stat__label">{card.label}</span>
        </div>
      ))}
    </section>
  );
}

function ItemsPanel({
  items,
  filters,
  setFilters,
  loading,
  onOpenDetail,
  run
}: {
  items: AdminItemRow[];
  filters: AdminFilters;
  setFilters: (filters: AdminFilters) => void;
  loading: boolean;
  onOpenDetail: (id: string) => void;
  run: (action: () => Promise<void>, successText: string) => Promise<void>;
}) {
  async function toggleStatus(item: AdminItemRow) {
    const next = item.status === "closed" ? "open" : "closed";
    if (next === "closed" && !window.confirm(`确定关闭「${item.title}」？`)) {
      return;
    }
    await run(
      () => setAdminItemStatus(item.id, next).then(() => undefined),
      next === "closed" ? "已关闭该条信息" : "已重新开放该条信息"
    );
  }

  async function remove(item: AdminItemRow) {
    const extra =
      item.claimCount > 0 ? `\n同时会删除 ${item.claimCount} 条认领申请。` : "";
    if (
      !window.confirm(`确定删除「${item.title}」？此操作不可撤销。${extra}`)
    ) {
      return;
    }
    await run(
      () => deleteAdminItem(item.id).then(() => undefined),
      "已删除该条信息"
    );
  }

  return (
    <section className="admin-panel">
      <div className="admin-filters">
        <input
          className="admin-input"
          placeholder="搜索名称、描述或地点"
          value={filters.q}
          onChange={(event) => setFilters({ ...filters, q: event.target.value })}
        />
        <select
          className="admin-input"
          value={filters.type}
          onChange={(event) =>
            setFilters({ ...filters, type: event.target.value as AdminFilters["type"] })
          }
        >
          <option value="">全部类型</option>
          <option value="lost">寻物</option>
          <option value="found">招领</option>
        </select>
        <select
          className="admin-input"
          value={filters.status}
          onChange={(event) =>
            setFilters({
              ...filters,
              status: event.target.value as AdminFilters["status"]
            })
          }
        >
          <option value="">全部状态</option>
          <option value="open">寻找中</option>
          <option value="contacted">已联系</option>
          <option value="closed">已关闭</option>
        </select>
        <button
          type="button"
          className="admin-button"
          onClick={() => setFilters(EMPTY_FILTERS)}
        >
          清空筛选
        </button>
      </div>

      {loading ? <p className="admin-muted">正在加载…</p> : null}
      {!loading && items.length === 0 ? (
        <p className="admin-muted">没有符合条件的信息。</p>
      ) : null}

      {items.length > 0 ? (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>名称</th>
                <th>类型</th>
                <th>状态</th>
                <th>地点</th>
                <th>联系方式</th>
                <th>认领</th>
                <th>图片</th>
                <th>创建时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <button
                      type="button"
                      className="admin-link"
                      onClick={() => onOpenDetail(item.id)}
                    >
                      {item.title}
                    </button>
                    <div className="admin-sublabel">{item.category}</div>
                  </td>
                  <td>{typeLabel(item.type)}</td>
                  <td>
                    <span className={`admin-badge admin-badge--${item.status}`}>
                      {statusLabel(item.status)}
                    </span>
                  </td>
                  <td>{item.location}</td>
                  <td className="admin-nowrap">{item.ownerContact}</td>
                  <td>
                    {item.claimCount > 0 ? (
                      <span className="admin-badge admin-badge--pending">
                        {item.claimCount}
                      </span>
                    ) : (
                      <span className="admin-muted">—</span>
                    )}
                  </td>
                  <td>{item.imageCount || "—"}</td>
                  <td className="admin-nowrap">{formatDateTime(item.createdAt)}</td>
                  <td className="admin-actions">
                    <button
                      type="button"
                      className="admin-button admin-button--sm"
                      onClick={() => onOpenDetail(item.id)}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="admin-button admin-button--sm"
                      onClick={() => void toggleStatus(item)}
                    >
                      {item.status === "closed" ? "重开" : "关闭"}
                    </button>
                    <button
                      type="button"
                      className="admin-button admin-button--sm admin-button--danger"
                      onClick={() => void remove(item)}
                    >
                      删除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function ClaimsPanel({
  claims,
  run
}: {
  claims: AdminClaim[];
  run: (action: () => Promise<void>, successText: string) => Promise<void>;
}) {
  if (claims.length === 0) {
    return <p className="admin-muted">目前还没有认领申请。</p>;
  }

  return (
    <section className="admin-panel">
      <ul className="admin-claims">
        {claims.map((claim) => (
          <li key={claim.id} className="admin-claim">
            <div className="admin-claim__head">
              <strong>{claim.itemTitle ?? "（条目已删除）"}</strong>
              <span className={`admin-badge admin-badge--${claim.status}`}>
                {claim.status === "contacted" ? "已联系" : "待处理"}
              </span>
            </div>
            <p className="admin-claim__desc">{claim.description}</p>
            <div className="admin-claim__meta">
              <span>联系方式：{claim.contact}</span>
              <span>{formatDateTime(claim.createdAt)}</span>
            </div>
            {claim.status !== "contacted" ? (
              <button
                type="button"
                className="admin-button admin-button--sm"
                onClick={() =>
                  void run(
                    () => markAdminClaimContacted(claim.id).then(() => undefined),
                    "已标记为已联系"
                  )
                }
              >
                标记为已联系
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 编辑弹窗                                                            */
/* ------------------------------------------------------------------ */

function EditDialog({
  detail,
  onClose,
  onSave
}: {
  detail: AdminItemDetail;
  onClose: () => void;
  onSave: (input: AdminItemInput) => Promise<void>;
}) {
  const [form, setForm] = useState<AdminItemInput>({
    type: detail.type,
    title: detail.title,
    category: detail.category,
    location: detail.location,
    occurredAt: toDateTimeLocal(new Date(detail.occurredAt)),
    description: detail.description,
    contactOwner: detail.ownerContact,
    status: detail.status
  });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setFormError("");
    try {
      // datetime-local 是本地时间，转成 ISO 再提交，避免时区偏移。
      await onSave({
        ...form,
        occurredAt: new Date(form.occurredAt).toISOString()
      });
    } catch (cause) {
      setFormError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="admin-dialog-backdrop" role="presentation" onClick={onClose}>
      <div
        className="admin-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="编辑发布信息"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="admin-dialog__head">
          <h2>编辑发布信息</h2>
          <button type="button" className="admin-button admin-button--sm" onClick={onClose}>
            关闭
          </button>
        </header>

        <form className="admin-dialog__form" onSubmit={submit}>
          <div className="admin-grid-2">
            <label className="admin-field">
              <span className="admin-field__label">类型</span>
              <select
                className="admin-input"
                value={form.type}
                onChange={(event) =>
                  setForm({ ...form, type: event.target.value as AdminItemInput["type"] })
                }
              >
                <option value="lost">寻物</option>
                <option value="found">招领</option>
              </select>
            </label>
            <label className="admin-field">
              <span className="admin-field__label">状态</span>
              <select
                className="admin-input"
                value={form.status}
                onChange={(event) =>
                  setForm({
                    ...form,
                    status: event.target.value as AdminItemInput["status"]
                  })
                }
              >
                <option value="open">寻找中</option>
                <option value="contacted">已联系</option>
                <option value="closed">已关闭</option>
              </select>
            </label>
          </div>

          <label className="admin-field">
            <span className="admin-field__label">名称</span>
            <input
              className="admin-input"
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
            />
          </label>

          <div className="admin-grid-2">
            <label className="admin-field">
              <span className="admin-field__label">类别</span>
              <select
                className="admin-input"
                value={form.category}
                onChange={(event) => setForm({ ...form, category: event.target.value })}
              >
                {CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </label>
            <label className="admin-field">
              <span className="admin-field__label">地点</span>
              <input
                className="admin-input"
                value={form.location}
                onChange={(event) => setForm({ ...form, location: event.target.value })}
              />
            </label>
          </div>

          <div className="admin-grid-2">
            <label className="admin-field">
              <span className="admin-field__label">发生时间</span>
              <input
                type="datetime-local"
                className="admin-input"
                value={form.occurredAt}
                onChange={(event) =>
                  setForm({ ...form, occurredAt: event.target.value })
                }
              />
            </label>
            <label className="admin-field">
              <span className="admin-field__label">联系方式</span>
              <input
                className="admin-input"
                value={form.contactOwner}
                onChange={(event) =>
                  setForm({ ...form, contactOwner: event.target.value })
                }
              />
            </label>
          </div>

          <label className="admin-field">
            <span className="admin-field__label">详细描述</span>
            <textarea
              className="admin-input admin-textarea"
              rows={6}
              value={form.description}
              onChange={(event) =>
                setForm({ ...form, description: event.target.value })
              }
            />
          </label>

          {formError ? (
            <p className="admin-alert admin-alert--error">{formError}</p>
          ) : null}

          <div className="admin-dialog__actions">
            <button type="button" className="admin-button" onClick={onClose}>
              取消
            </button>
            <button
              type="submit"
              className="admin-button admin-button--primary"
              disabled={saving}
            >
              {saving ? "正在保存…" : "保存修改"}
            </button>
          </div>
        </form>

        {detail.claims.length > 0 ? (
          <section className="admin-dialog__claims">
            <h3>认领申请（{detail.claims.length}）</h3>
            <ul>
              {detail.claims.map((claim) => (
                <li key={claim.id}>
                  <div className="admin-claim__meta">
                    <span>{claim.contact}</span>
                    <span>{formatDateTime(claim.createdAt)}</span>
                  </div>
                  <p>{claim.description}</p>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}
