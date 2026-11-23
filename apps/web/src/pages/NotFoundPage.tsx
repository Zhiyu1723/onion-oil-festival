import { Link } from "react-router-dom";

export function NotFoundPage() {
  return (
    <div className="shell page-shell">
      <div className="empty-state empty-state--compact">
        <span aria-hidden="true">404</span>
        <h1>这张信息票不存在</h1>
        <p>链接可能已经失效，或者地址写错了。</p>
        <Link className="button button--primary" to="/">
          返回信息板
        </Link>
      </div>
    </div>
  );
}
