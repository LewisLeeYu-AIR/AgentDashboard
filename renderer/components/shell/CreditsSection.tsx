import { useCallback, useEffect, useState } from 'react';
import type { AppSettings, CreditBinding, CreditsConfig, McpServerConfig } from '../../../core/types';
import {
  getMcpServers, probeMcpServers, serializeMcpServers, type McpProbeServer,
} from '../../api';
import { CREDIT_AGENT_LABELS, CREDIT_AGENT_IDS, DEFAULT_CREDIT_REFRESH_SEC, type CreditAgentId, type CreditRefreshInterval } from '../../../core/credits/types';

interface CreditsSectionProps {
  settings: AppSettings;
  onChange: (credits: CreditsConfig) => void;
}

const TOOL_PLACEHOLDER: Record<CreditAgentId, string> = {
  workbuddy: 'workbuddy_credits',
};

/** 设置页「积分与 MCP」区：只读查看本机 mcp.json、只读探测、选择每个积分 agent 的绑定 */
export function CreditsSection({ settings, onChange }: CreditsSectionProps) {
  const credits: CreditsConfig = settings.credits ?? {};
  const [servers, setServers] = useState<Record<string, McpServerConfig>>({});
  const [mcpMessage, setMcpMessage] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [probing, setProbing] = useState(false);
  const [reports, setReports] = useState<McpProbeServer[] | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

  const reloadMcp = useCallback(async (announce: boolean) => {
    setReloading(true);
    if (announce) setMcpMessage(null);
    try {
      const list = await getMcpServers();
      setServers(list);
      setReports(null);
      if (announce) setMcpMessage(`已读取 ${Object.keys(list).length} 个 MCP 服务`);
    } catch (cause) {
      setMcpMessage(cause instanceof Error ? cause.message : 'mcp.json 读取失败');
    } finally {
      setReloading(false);
    }
  }, []);

  useEffect(() => {
    void reloadMcp(false);
  }, [reloadMcp]);

  const updateCredits = (next: CreditsConfig) => onChange(next);

  const updateBinding = (id: CreditAgentId, patch: Partial<CreditBinding> | null) => {
    const current = credits[id];
    const next: CreditsConfig = { ...credits };
    if (patch === null) {
      delete next[id];
    } else {
      const merged: CreditBinding = {
        server: patch.server ?? current?.server ?? '',
        ...(patch.tool !== undefined ? { tool: patch.tool } : current?.tool ? { tool: current.tool } : {}),
      };
      next[id] = merged;
    }
    updateCredits(next);
  };

  const probe = async () => {
    setProbing(true);
    setProbeError(null);
    try {
      setReports(await probeMcpServers(Object.keys(servers)));
    } catch (cause) {
      setProbeError(cause instanceof Error ? cause.message : '探测失败');
    } finally {
      setProbing(false);
    }
  };

  const serverNames = Object.keys(servers);
  const toolsOf = (server: string): string[] =>
    reports?.find((r) => r.server === server)?.tools.map((t) => t.name) ?? [];

  return (
    <section className="sw-group">
      <div className="sw-group__head">
        <span className="sw-group__icon" aria-hidden="true"><GroupIcon kind="shield" /></span>
        <div>
          <h2 className="sw-group__title">积分与 MCP</h2>
          <p className="sw-group__desc">
            WorkBuddy 默认使用内置查询，也可绑定 MCP 服务。
          </p>
        </div>
      </div>

      <div className="sw-row settings-row settings-row--stack">
        <div className="sw-row__text">
          <div className="sw-row__label">MCP 服务（本机 mcp.json · 只读）</div>
          <p className="sw-row__desc">
            出于本地安全隔离考虑，网页端不提供命令写入。请在 <code>%APPDATA%/AgentDashboard/mcp.json</code> 手动编辑或运行 <code>node tools/mcp-credits/connect.mjs</code> 配置；凭据请用 <code>${'{WORKBUDDY_*}'}</code> / <code>${'{AGENTDASH_*}'}</code> 环境变量引用。
          </p>
        </div>
        <textarea
          className="sw-code"
          aria-label="已加载的 MCP 服务配置（只读）"
          readOnly
          spellCheck={false}
          rows={6}
          value={serverNames.length > 0 ? serializeMcpServers(servers) : '// 尚未在本机 mcp.json 中配置 MCP 服务'}
        />
        <div className="sw-inline-actions">
          <button className="sw-btn sw-btn--ghost" type="button" onClick={() => void reloadMcp(true)} disabled={reloading}>
            {reloading ? '读取中…' : '重新读取'}
          </button>
          <button className="sw-btn sw-btn--ghost" type="button" onClick={() => void probe()}
            disabled={probing || serverNames.length === 0}>
            {probing ? '探测中…' : '探测服务'}
          </button>
          {mcpMessage && <span className="sw-inline-hint" role="status">{mcpMessage}</span>}
          {probeError && <span className="sw-inline-hint is-error" role="alert">{probeError}</span>}
        </div>
        {reports && reports.length > 0 && (
          <ul className="sw-mcp-report">
            {reports.map((report) => (
              <li key={report.server} className={`sw-mcp-report__item is-${report.health}`}>
                <span className="sw-mcp-report__name">{report.server}</span>
                {report.health === 'ok'
                  ? <span className="sw-mcp-report__tools">
                    {report.tools.length === 0 ? '未提供工具' : report.tools.map((tool) => tool.name).join(' · ')}
                  </span>
                  : <span className="sw-mcp-report__tools">{report.note ?? '无法连接'}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>

      {CREDIT_AGENT_IDS.map((id) => {
        const binding = credits[id];
        const tools = binding ? toolsOf(binding.server) : [];
        return (
          <div className="sw-row settings-row" key={id}>
            <div className="sw-row__text">
              <div className="sw-row__label">{CREDIT_AGENT_LABELS[id]}</div>
              <p className="sw-row__desc">
                {binding ? `通过 ${binding.server} 读取积分` : '未绑定 MCP：显示本机已用积分'}
              </p>
            </div>
            <div className="sw-row__control sw-credit-binding">
              <div className="sw-select">
                <select aria-label={`${CREDIT_AGENT_LABELS[id]} MCP 服务`}
                  value={binding?.server ?? ''}
                  onChange={(event) => updateBinding(id, event.target.value ? { server: event.target.value } : null)}>
                  <option value="">不使用（本机记录）</option>
                  {serverNames.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
                <ChevronDown />
              </div>
              {binding && (
                <>
                  {tools.length > 0 && (
                    <div className="sw-select">
                      <select aria-label={`${CREDIT_AGENT_LABELS[id]} 积分工具`}
                        value={tools.includes(binding.tool ?? '') ? binding.tool : ''}
                        onChange={(event) => updateBinding(id, { tool: event.target.value || undefined })}>
                        <option value="">自动选择</option>
                        {tools.map((tool) => <option key={tool} value={tool}>{tool}</option>)}
                      </select>
                      <ChevronDown />
                    </div>
                  )}
                  {/* 探测到之后以下拉为准；未探测（或手填了列表外的名字）时才给输入框 */}
                  {!(tools.length > 0 && tools.includes(binding.tool ?? '')) && (
                    <input className="sw-input" type="text" value={binding.tool ?? ''}
                      aria-label={`${CREDIT_AGENT_LABELS[id]} 工具名`}
                      placeholder={`${TOOL_PLACEHOLDER[id]}（留空自动选择）`}
                      onChange={(event) => updateBinding(id, { tool: event.target.value || undefined })} />
                  )}
                </>
              )}
            </div>
          </div>
        );
      })}

      {CREDIT_AGENT_IDS.map((id) => (
        <label className="sw-row settings-row" key={`${id}-refresh`}>
          <div className="sw-row__text">
            <div className="sw-row__label">{CREDIT_AGENT_LABELS[id]} 查询频率</div>
          </div>
          <div className="sw-row__control sw-select">
            <select aria-label={`${CREDIT_AGENT_LABELS[id]} 查询频率`}
              value={credits.refreshIntervals?.[id] ?? DEFAULT_CREDIT_REFRESH_SEC}
              onChange={(event) => updateCredits({ ...credits, refreshIntervals: {
                ...credits.refreshIntervals, [id]: Number(event.target.value) as CreditRefreshInterval,
              } })}>
              <option value={18000}>每 5 小时</option>
              <option value={86400}>每 24 小时</option>
            </select>
            <ChevronDown />
          </div>
        </label>
      ))}

      <label className="sw-row settings-row">
        <div className="sw-row__text">
          <div className="sw-row__label">MCP 不可用时显示本机记录</div>
          <p className="sw-row__desc">本机记录只包含已用积分</p>
        </div>
        <div className="sw-row__control">
          <input className="sw-check" type="checkbox" aria-label="MCP 不可用时显示本机记录"
            checked={credits.localFallback !== false}
            onChange={(event) => updateCredits({ ...credits, localFallback: event.target.checked })} />
        </div>
      </label>

    </section>
  );
}

function ChevronDown() {
  return (
    <svg className="sw-select__chevron" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5.5 7.8 4.5 4.4 4.5-4.4" />
    </svg>
  );
}

function GroupIcon({ kind }: { kind: 'shield' }) {
  void kind;
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true">
      <path d="M10 2.4 16.3 4.7v5.1c0 3.7-2.6 6.2-6.3 7.7-3.7-1.5-6.3-4-6.3-7.7V4.7L10 2.4Z" />
      <path d="M7.4 9.9h5.2M10 7.3v5.2" />
    </svg>
  );
}
