import type { CoreConnection } from '../../hooks/useDashboard';
import { ThemeToggle } from './ThemeToggle';

export interface DashboardToolbarProps {
  connection: CoreConnection;
  sourceLabel: string;
  sourceTitle?: string;
  warning: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenSettings?: () => void;
  showTheme?: boolean;
}

/** 连接状态 + 主题 / 设置 / 刷新。页头与卡包封面共用同一套控件。 */
export function DashboardToolbar({
  connection, sourceLabel, sourceTitle, warning, refreshing, onRefresh, onOpenSettings, showTheme = true,
}: DashboardToolbarProps) {
  return (
    <div className="dashboard-toolbar">
      <span className={`source-badge source-badge--${connection} ${warning ? 'source-badge--warning' : ''}`}
        title={sourceTitle}>
        <span />{sourceLabel}
      </span>
      {showTheme && <ThemeToggle />}
      <a className="icon-button" href="/settings" aria-label="打开设置" title="设置"
        onClick={(event) => { if (onOpenSettings) { event.preventDefault(); onOpenSettings(); } }}>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M8.2 2.8h3.6l.5 2 1.6.9 1.9-.7 1.8 3.1-1.5 1.4v1.8l1.5 1.4-1.8 3.1-1.9-.7-1.6.9-.5 2H8.2l-.5-2-1.6-.9-1.9.7-1.8-3.1 1.5-1.4V9.5L2.4 8.1 4.2 5l1.9.7 1.6-.9.5-2Z" />
          <circle cx="10" cy="10.4" r="2.5" />
        </svg>
      </a>
      <button className="refresh-button" type="button" onClick={onRefresh} disabled={refreshing}>
        <svg className={refreshing ? 'is-spinning' : ''} viewBox="0 0 20 20" aria-hidden="true">
          <path d="M16.2 7.2A6.5 6.5 0 1 0 16 13" />
          <path d="M16.2 3.5v3.8h-3.8" />
        </svg>
        <span>{refreshing ? '刷新中' : '刷新'}</span>
      </button>
    </div>
  );
}
