import type { ReactNode } from 'react';

const tileIcons = {
  install: 'M12 4v10M8 10.5l4 4 4-4M5 19.5h14',
  terminal: 'M6 8l4 4-4 4M12.5 16.5H18',
  error: 'M12 5.5v8.5M12 17.5v1',
};

/** An empty or error state (DESIGN 5.7); large where it fills the page, not a column. */
export function EmptyState({
  kind,
  title,
  detail,
  size,
  children,
}: {
  kind: keyof typeof tileIcons;
  title: string;
  detail?: string;
  size?: 'large';
  children?: ReactNode;
}) {
  return (
    <div className="empty-state" data-size={size}>
      <span className="empty-tile" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
          <path
            d={tileIcons[kind]}
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <p className="empty-title">{title}</p>
      {detail ? <p className="empty-detail">{detail}</p> : null}
      {children ? <div className="empty-body">{children}</div> : null}
    </div>
  );
}
