import type { ButtonHTMLAttributes } from 'react';

// The app's one icon set (DESIGN 5.9): 16 px, one 1.5 px line, the color of the text around it.
const paths = {
  open: 'M6.5 3.5h-3v9h9v-3M9 3h4v4M13 3L7.5 8.5',
  edit: 'M3 13l.6-2.8 7.3-7.3 2.2 2.2-7.3 7.3zM9.4 4.4l2.2 2.2',
  remove: 'M3 4.5h10M6.2 4.5V3h3.6v1.5M4.3 4.5l.6 8.5h6.2l.6-8.5M6.8 7v3.5M9.2 7v3.5',
  check: 'M3.5 8.5l3 3 6-7',
  ring: 'M8 3.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 1 0 0-9z',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.6L13 5.8M13 2.8v3h-3',
  down: 'M4 6.2L8 10l4-3.8',
  up: 'M4 9.8L8 6l4 3.8',
  coupon:
    'M1.75 3.75h12.5v2.5a1.75 1.75 0 0 0 0 3.5v2.5H1.75v-2.5a1.75 1.75 0 0 0 0-3.5zM8 6v.4M8 9.6v.4',
};
type IconName = keyof typeof paths;

/** The drawing alone, for a control or a word that already has its name. */
export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d={paths[name]}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A state shown as an icon; the word it stands for is its tooltip and its accessible label. */
export function Mark({ name, label }: { name: IconName; label: string }) {
  return (
    <span className="mark" role="img" aria-label={label} title={label}>
      <Icon name={name} />
    </span>
  );
}

/** A button that is an icon. `label`: its word; `tooltip` when the two should differ. */
export function IconButton({
  name,
  label,
  tooltip = label,
  busy = false,
  ...rest
}: {
  name: IconName;
  label: string;
  tooltip?: string;
  /** Its work goes on: the icon turns. */
  busy?: boolean;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'name' | 'children'>) {
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={label}
      title={tooltip}
      data-busy={busy ? 'true' : undefined}
      {...rest}
    >
      <Icon name={name} />
    </button>
  );
}

/** A link out of the app, as an icon right after what it belongs to. */
export function IconLink({ href, label, of }: { href: string; label: string; of: string }) {
  return (
    <a
      className="icon-button"
      href={href}
      target="_blank"
      rel="noreferrer"
      title={label}
      aria-label={`${of} ${label}`}
    >
      <Icon name="open" />
    </a>
  );
}
