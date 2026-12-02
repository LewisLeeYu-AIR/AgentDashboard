import type { PodStatus } from '../../lib/status';

interface StatusPillProps {
  status: PodStatus;
}

function StatusIcon({ icon }: { icon: PodStatus['icon'] }) {
  switch (icon) {
    case 'ok':
      return (
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <circle cx="6" cy="6" r="5" />
          <path d="M3.6 6.2 5.3 7.9 8.4 4.4" />
        </svg>
      );
    case 'warn':
      return (
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M6 1.6 11 10H1Z" />
          <path d="M6 4.6v2.4M6 8.4v.2" />
        </svg>
      );
    case 'lock':
      return (
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <rect x="2.6" y="5.2" width="6.8" height="5" rx="1" />
          <path d="M4 5.2V4a2 2 0 0 1 4 0v1.2" />
        </svg>
      );
    case 'offline':
      return (
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <circle cx="6" cy="6" r="4.4" />
          <path d="M2.5 2.5l7 7" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <circle cx="6" cy="6" r="4.6" />
          <path d="M6 3.4V6l1.8 1.4" />
        </svg>
      );
  }
}

export function StatusPill({ status }: StatusPillProps) {
  return (
    <div className={`status-pill status-pill--${status.tone}`} role="status">
      <StatusIcon icon={status.icon} />
      <span className="status-pill__en">{status.labelEn}</span>
      <span className="status-pill__divider">/</span>
      <span className="status-pill__zh">{status.label}</span>
    </div>
  );
}
