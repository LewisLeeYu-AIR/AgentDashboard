import type { ReactNode } from 'react';
import type { AgentSnapshot, Freshness, Metric } from '../../../core/types';
import { QUOTA_TOOL_ID } from '../../../core/quota-sources';
import { metricReading } from '../../lib/format';
import { fullDateTime } from '../../lib/status';
import { shouldShowValues } from '../../lib/state';
import { toolName } from '../../lib/agent-presentation';

export function ToolUsagePanel({ agent, freshness, children }: { agent: AgentSnapshot; freshness: Freshness; children?: ReactNode }) {
  const visible = shouldShowValues(agent.health, freshness);
  const customQuota = agent.toolId === QUOTA_TOOL_ID;
  const unconfigured = agent.providerName === '未配置';
  const note = unconfigured ? `请先在 ${toolName(agent)} 中配置模型服务商，仪表盘会自动读取。`
    : agent.health === 'auth-required' ? `服务商拒绝了凭据，请检查 ${toolName(agent)} 中该服务商的 API Key。`
      : freshness === 'expired' ? '读数已过期，已隐藏旧数值。请刷新后查看最新账户与本机用量。'
      : agent.health === 'unreachable' ? '查询暂时失败，保留上次成功读数，稍后自动重试。'
        : agent.health === 'no-data' ? '暂未获取到账户读数。请检查原工具配置与登录状态。'
          : agent.primary.kind === 'counter' ? '服务商余额暂不可查询，当前仅显示本机记录。'
            : '账户读数按服务商分别展示，不合并不同账户余额。';
  const readout = (metric: Metric) => {
    if (!visible) return '—';
    const reading = metricReading(metric);
    const currency = reading.unit === '¥' || reading.unit === '$';
    const unit = <small className="reading-unit">{reading.unit}</small>;
    return currency ? <>{unit}{reading.value}</> : <>{reading.value} {unit}</>;
  };
  return <section className="usage-panel tool-usage" aria-label={`${agent.name} 数据概览`}>
    <div className="usage-panel__header">
      <span className="usage-panel__title-zh">数据概览</span>
      {!children && <span className="usage-panel__meta">{customQuota ? agent.providerName : agent.primary.kind === 'counter' ? '本机记录' : '账户与本机'}</span>}
    </div>
    {children}
    <dl className="tool-usage__readings">
      <div><dt>{agent.health === 'no-data' || agent.hasReading === false ? '账户读数' : metricReading(agent.primary).label}</dt><dd>{readout(agent.primary)}</dd></div>
      {!customQuota && agent.primary.kind !== 'counter' && <div><dt>本机 Token · {agent.burn?.period === 'day' ? '今日' : '本周'}</dt><dd>{visible && agent.burn ? agent.burn.value.toLocaleString('zh-CN') : freshness === 'expired' ? '读数已过期' : agent.burn ? '暂不可读' : '暂无记录'}</dd></div>}
    </dl>
    {customQuota ? (agent.health !== 'ok' || freshness === 'expired') && <p className="tool-usage__note">
      {agent.degraded ?? (agent.health === 'ok' ? '读数已过期，请刷新。' : '请在设置中测试此额度来源。')}
    </p> : <>
      {(!children || unconfigured || agent.health !== 'ok' || freshness === 'expired') && <p className="tool-usage__note">{note}</p>}
      {!children && <p className="tool-usage__coverage">{agent.burn ? agent.burnNote ?? '本机用量不代表完整账户账单。' : '本机用量仅含当前设备的可识别记录，尚无记录时不显示为零。'}</p>}
    </>}
    {!children && <div className="tool-usage__updated"><span>{agent.health === 'unreachable' && agent.hasReading !== false ? '上次成功读数' : '数据时间'}</span><span>{agent.health === 'no-data' || agent.hasReading === false ? '等待读数' : fullDateTime(agent.fetchedAt)}</span></div>}
  </section>;
}
