import brandMark from '../../assets/brand-mark.png';
import { AgentIcon } from '../cluster/AgentIcon';
import { WalletBrand } from '../wallet/WalletBrand';
import { WalletOverviewHeader } from '../wallet/WalletOverviewHeader';
import { agentAccent } from '../../lib/status';

interface ConnectionStateProps {
  loading: boolean;
  error: string | null;
  agentId?: string;
  onRetry: () => void;
}

// 桌面版的核心服务随应用在进程内启动，用户不需要（也无法）执行 npm run dev:core
const isElectron = typeof navigator !== 'undefined' && navigator.userAgent.includes('Electron');

export function ConnectionState({ loading, error, agentId, onRetry }: ConnectionStateProps) {
  if (typeof document !== 'undefined' && document.documentElement.classList.contains('folder-window')) {
    return (
      <main className="wallet-deck folder-start" aria-busy={loading}>
        <WalletOverviewHeader />
        {loading && (
          <div className="folder-start__watermark" data-agent-accent={agentId ? agentAccent(agentId) : undefined} aria-hidden="true">
            {agentId
              ? <AgentIcon id={agentId} name={agentId} relief="board" />
              : <img className="folder-start__watermark-brand" src={brandMark} alt="" />}
          </div>
        )}
        <div className="folder-start__cover" aria-hidden="true" />
        <div className="wallet-pack__footer">
          <WalletBrand />
          <div className="folder-start__status">
            <span role="status">{loading ? '正在读取额度…' : error ?? '暂时无法读取额度'}</span>
            {!loading && <button className="refresh-button" type="button" onClick={onRetry}>重新连接</button>}
          </div>
        </div>
      </main>
    );
  }
  return (
    <main className="connection-state">
      <div className={`connection-state__dial ${loading ? 'is-connecting' : ''}`} aria-hidden="true">
        <span />
      </div>
      <span className="brand__eyebrow">LOCAL QUOTA MONITOR</span>
      <h1>{loading ? '正在连接本地 Core' : '无法连接本地 Core'}</h1>
      <p>{loading ? '读取最新额度与运行状态' : error ?? '服务暂不可用，请稍后重试'}</p>
      {!loading && (
        <button className="refresh-button" type="button" onClick={onRetry}>重新连接</button>
      )}
      {!loading && (isElectron
        ? <span>核心服务随应用启动，连不上时请重启应用。</span>
        : <code>npm run dev:core</code>)}
    </main>
  );
}
