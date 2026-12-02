interface WalletOverviewHeaderProps {
  onOpenOverview?: (source: HTMLButtonElement) => void;
}

export function WalletOverviewHeader({ onOpenOverview }: WalletOverviewHeaderProps) {
  return (
    <header className="wallet-overview-header">
      <span>全部仪表</span>
      <button type="button" className="icon-button wallet-overview-button" data-wallet-focus="overview"
        aria-label="进入总览" title="进入总览"
        disabled={!onOpenOverview} onClick={(event) => onOpenOverview?.(event.currentTarget)}>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M4.5 5.5h11 M4.5 10h11 M4.5 14.5h11" />
        </svg>
      </button>
    </header>
  );
}
