import { Link } from "react-router-dom";
import type { ItemSummary } from "../types";
import {
  formatShortDate,
  statusLabel,
  typeGlyph,
  typeLabel
} from "../utils";

interface ItemCardProps {
  item: ItemSummary;
}

export function ItemCard({ item }: ItemCardProps) {
  return (
    <Link
      className={`ticket-card ticket-card--${item.type}`}
      to={`/items/${item.id}`}
    >
      <div className="ticket-stub" aria-hidden="true">
        <span>{typeGlyph(item.type)}</span>
        <small>{typeLabel(item.type)}</small>
      </div>
      <div className="ticket-main">
        <div className="ticket-heading">
          <div>
            <p className="ticket-kicker">
              {item.type === "lost" ? "正在寻找" : "等待认领"} ·{" "}
              {item.category}
            </p>
            <h2>{item.title}</h2>
          </div>
          <span className={`status-badge status-badge--${item.status}`}>
            {statusLabel(item.status)}
          </span>
        </div>
        {item.coverImage && (
          <div className="ticket-cover">
            <img
              src={item.coverImage}
              alt={`${item.title}参考图片`}
              loading="lazy"
            />
          </div>
        )}
        <p className="ticket-description">{item.description}</p>
        {item.matchReason && (
          <p className="ticket-match">
            <span>可能相关</span>
            {item.matchReason}
          </p>
        )}
        <dl className="ticket-meta">
          <div>
            <dt>地点</dt>
            <dd>{item.location}</dd>
          </div>
          <div>
            <dt>时间</dt>
            <dd>{formatShortDate(item.occurredAt)}</dd>
          </div>
        </dl>
        <span className="ticket-link">
          查看详情
          <svg
            className="inline-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M7 17 17 7M8 7h9v9" />
          </svg>
        </span>
      </div>
    </Link>
  );
}
