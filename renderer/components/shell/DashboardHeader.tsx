import brandMark from '../../assets/brand-mark.png';
import type { CoreConnection } from '../../hooks/useDashboard';
import { DashboardToolbar } from './DashboardToolbar';

interface DashboardHeaderProps {
  connection: CoreConnection;
  sourceLabel: string;
  sourceTitle?: string;
  warning: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenSettings?: () => void;
  focusableTitle?: boolean;
  showTheme?: boolean;
  title?: string;
  backLabel?: string;
  onBack?: () => void;
}

export function DashboardHeader({
  connection, sourceLabel, sourceTitle, warning, refreshing, onRefresh, onOpenSettings, focusableTitle, title, onBack, backLabel = '返回卡包', showTheme = true,
}: DashboardHeaderProps) {
  return (
    <header className="dashboard-header">
      <div className="brand">
        {onBack && (
          <button type="button" className="agent-stage__back" onClick={onBack} aria-label={backLabel} title={backLabel}>
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m12 4-6 6 6 6M6 10h10" /></svg>
          </button>
        )}
        {!title && <img className="brand__mark" src={brandMark} alt="" aria-hidden="true" />}
        <div className="brand__text">
          <h1 className="brand__wordmark" tabIndex={focusableTitle ? -1 : undefined} title={title}>{title ?? 'AGENTDASHBOARD'}</h1>
          {!title && <span className="brand__eyebrow">LOCAL QUOTA MONITOR</span>}
        </div>
      </div>

      <DashboardToolbar connection={connection} sourceLabel={sourceLabel} sourceTitle={sourceTitle} warning={warning}
        refreshing={refreshing} onRefresh={onRefresh} onOpenSettings={onOpenSettings} showTheme={showTheme} />
    </header>
  );
}
