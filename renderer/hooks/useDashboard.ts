import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppSettings, HistorySet, RuntimeInfo, SnapshotSet, TokenCounterPeriod } from '../../core/types';
import { QUOTA_TOOL_ID } from '../../core/quota-sources';
import { getHistory, getRuntime, getSettings, getSnapshot, getTokens, refreshSnapshot } from '../api';
import type { TokenReport } from '../../core/token-meter/types';
import type { PeriodTokenReports } from '../../core/token-meter/presentation';
import { creditAccountScale, getFreshness } from '../lib/state';
import { creditCycleLabel } from '../lib/credit-period';
import { applyQuotaGroup, quotaMetric, selectedQuotaGroup } from '../../core/antigravity-quota';

const groupKey = 'agentdashboard.antigravity.group';
function readGroupChoice() {
  try { return localStorage.getItem(groupKey); } catch { return null; }
}

export type CoreConnection = 'connecting' | 'online' | 'offline';

function errorMessage(error: unknown): string {
  if (error instanceof TypeError) return '无法连接 127.0.0.1 core，请确认服务已启动';
  return error instanceof Error ? error.message : '未知连接错误';
}

export function useDashboard() {
  const [groupChoice, setGroupChoice] = useState(readGroupChoice);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === groupKey || event.key === null) setGroupChoice(readGroupChoice());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  function selectGroup(name: string) {
    setGroupChoice(name);
    try { localStorage.setItem(groupKey, name); } catch { /* Keep the choice for this window. */ }
  }
  const [snapshot, setSnapshot] = useState<SnapshotSet | null>(null);
  const [history, setHistory] = useState<HistorySet | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [tokens, setTokens] = useState<TokenReport | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [periodTokens, setPeriodTokens] = useState<PeriodTokenReports | null>(null);
  const selectedPeriod = useRef<TokenCounterPeriod>('auto');
  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [now, setNow] = useState(Date.now());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [connection, setConnection] = useState<CoreConnection>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  // 每次「手动刷新成功」递增，作为仪表扫针动画的触发信号（自动轮询 / focus 不触发）
  const [sweepToken, setSweepToken] = useState(0);
  const requestId = useRef(0);

  const loadTokens = useCallback(async (id: number, period: TokenCounterPeriod = selectedPeriod.current) => {
    if (id !== requestId.current) return;
    selectedPeriod.current = period;
    try {
      const [report, codex, zcode] = await Promise.all([
        getTokens(),
        period === 'window' ? Promise.resolve(null) : getTokens(period === 'day' ? 'day' : 'calendar-week', 'codex'),
        getTokens(period === 'day' ? 'day' : period === 'week' ? 'calendar-week' : 'rolling-5h', 'zcode'),
      ]);
      if (id !== requestId.current) return;
      setTokens(report);
      setPeriodTokens({ period, codex, zcode });
      setTokenError(null);
    } catch {
      if (id === requestId.current) { setTokenError('Token 记录暂不可用'); setPeriodTokens(null); }
    }
  }, []);

  const loadHistory = useCallback(async (id: number, period: TokenCounterPeriod) => {
    void loadTokens(id, period);
    try {
      const next = await getHistory();
      if (id !== requestId.current) return;
      setHistory(next);
      setHistoryError(next.error);
      setNow(Date.now());
    } catch {
      if (id === requestId.current) setHistoryError('历史记录暂不可用');
    }
  }, [loadTokens]);

  useEffect(() => {
    if (tokens?.coverage !== 'warming') return;
    const timer = window.setTimeout(() => void loadTokens(requestId.current), 1500);
    return () => window.clearTimeout(timer);
  }, [tokens, loadTokens]);

  const initialize = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setRefreshing(true);
    setConnection('connecting');
    setError(null);
    let initial: [SnapshotSet, RuntimeInfo, AppSettings];
    try {
      // 页面加载 / F5 强制取一次最新快照，不走 core 的 TTL 缓存，
      // 否则切换模型后刷新仍可能拿到切换前的旧读数。
      initial = await Promise.all([refreshSnapshot(), getRuntime(), getSettings()]);
    } catch (cause) {
      if (id !== requestId.current) return;
      setError(errorMessage(cause));
      setConnection('offline');
      setLoading(false);
      setRefreshing(false);
      return;
    }
    if (id !== requestId.current) return;
    // 首屏直接用本次强制取到的快照出画面
    const [initialSnapshot, nextRuntime, nextSettings] = initial;
    setSnapshot(initialSnapshot);
    setRuntime(nextRuntime);
    setSettings(nextSettings);
    setNow(Date.now());
    setConnection('online');
    setLoading(false);
    setRefreshing(false);
    await loadHistory(id, nextSettings.tokenCounterPeriod);
  }, [loadHistory]);

  const loadSnapshot = useCallback(async (manual = false) => {
    const id = ++requestId.current;
    setRefreshing(true);
    setError(null);
    try {
      const [nextSettings, next] = await Promise.all([
        getSettings(), manual ? refreshSnapshot() : getSnapshot(),
      ]);
      if (id !== requestId.current) return;
      setSnapshot(next);
      setSettings(nextSettings);
      setNow(Date.now());
      setConnection('online');
      void loadHistory(id, nextSettings.tokenCounterPeriod);
      if (manual) {
        setSweepToken((token) => token + 1);
        const noNewData = next.agents
          .filter((agent) => getFreshness(agent, Date.now()) === 'expired')
          .map((agent) => agent.name);
        setAnnouncement(noNewData.length > 0
          ? `数据已刷新；${noNewData.join('、')} 数据源暂无新事件，产生用量后自动更新`
          : '数据已刷新，读数来自最新快照');
      }
    } catch (cause) {
      if (id !== requestId.current) return;
      setError(errorMessage(cause));
      setConnection('offline');
      if (manual) setAnnouncement('刷新失败，仍显示最后一次可用数据');
    } finally {
      if (id === requestId.current) setRefreshing(false);
    }
  }, [loadHistory]);

  useEffect(() => {
    void initialize();
    return () => { requestId.current += 1; };
  }, [initialize]);

  useEffect(() => {
    const clock = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(clock);
  }, []);

  useEffect(() => {
    if (!snapshot) return;
    const interval = window.setInterval(
      () => void loadSnapshot(),
      (settings?.refreshIntervalSec ?? 60) * 1000,
    );
    const onFocus = () => void loadSnapshot();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [loadSnapshot, settings?.refreshIntervalSec, snapshot]);

  const displaySnapshot = useMemo(() => {
    if (!snapshot || !settings) return snapshot;
    return {
      ...snapshot,
      agents: snapshot.agents.map((agent) => {
        if (agent.quotaGroups?.length) return applyQuotaGroup(agent, selectedQuotaGroup(agent.quotaGroups, groupChoice));
        if (agent.toolId === QUOTA_TOOL_ID) return agent;
        // 账户积分（服务商直供剩余值）一律用设置阈值作表盘满量程，按数据形状判定，不绑定某个 agent id。
        if (agent.primary.kind === 'ratio' && agent.primary.unit === 'point' && agent.primary.remaining !== null) {
          const threshold = settings.credits?.creditThresholds?.[agent.id]?.value ?? settings.balanceThresholds[agent.id];
          return { ...agent, primary: creditAccountScale(agent.primary, threshold) };
        }
        if (agent.primary.kind !== 'absolute') return agent;
        // 积分卡：core 已按周期阈值给出最终值；这里只补周期注记与旧纯数值阈值的兜底
        if (agent.primary.unit === 'point') {
          const cycle = settings.credits?.creditThresholds?.[agent.id];
          const plain = settings.balanceThresholds[agent.id];
          const threshold = cycle?.value ?? (typeof plain === 'number' && plain > 0 ? plain : agent.primary.threshold);
          return {
            ...agent,
            primary: { ...agent.primary, threshold },
            cycleNote: cycle ? creditCycleLabel(cycle, now) : null,
          };
        }
        if (!Object.prototype.hasOwnProperty.call(settings.balanceThresholds, agent.id)) return agent;
        return {
          ...agent,
          primary: {
            ...agent.primary,
            threshold: settings.balanceThresholds[agent.id] ?? null,
          },
        };
      }),
    };
  }, [settings, snapshot, now, groupChoice]);

  const groups = snapshot?.agents.find(agent => agent.id === 'antigravity')?.quotaGroups;
  const activeGroup = groups?.length ? selectedQuotaGroup(groups, groupChoice).name : undefined;
  const displayHistory = useMemo(() => {
    if (!history || !activeGroup) return history;
    return { ...history, agents: history.agents.map(agent => agent.agentId !== 'antigravity' ? agent : {
      ...agent, points: agent.points.flatMap(point => {
        const group = point.quotaGroups?.find(item => item.name === activeGroup);
        const primary = group && (quotaMetric(group, 'fiveHour') ?? quotaMetric(group, 'weekly'));
        return primary ? [{ ...point, primary }] : [];
      }),
    }) };
  }, [history, activeGroup]);

  return {
    snapshot: displaySnapshot,
    history: displayHistory,
    activeGroup, selectGroup,
    historyError,
    tokens,
    tokenError,
    periodTokens,
    runtime,
    settings,
    now,
    loading,
    refreshing,
    connection,
    error,
    announcement,
    sweepToken,
    initialize,
    loadSnapshot,
  };
}
