import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { AgentSnapshot, AppSettings, CreditPeriod, CreditThreshold } from '../../core/types';
import { getSettings, getSnapshot, putSettings } from '../api';
import { CreditsSection } from '../components/shell/CreditsSection';
import { QuotaSourcesSection } from '../components/shell/QuotaSourcesSection';
import { QUOTA_TOOL_ID, isQuotaSources } from '../../core/quota-sources';

interface SettingsPageProps {
  /** 背景仪表台的真实快照，用于余额阈值区；缺省时自行读取 */
  agents?: readonly AgentSnapshot[];
  onClose?: () => void;
  onSaved?: () => void;
}

function parseThreshold(raw: string): { value: number | null; message: string | null } {
  const text = raw.trim();
  if (text === '') return { value: null, message: null };
  if (!/^\d+(\.\d+)?$/.test(text)) {
    return { value: null, message: '请输入非负数字（可含小数），或留空' };
  }
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) {
    return { value: null, message: '阈值必须为非负数字' };
  }
  return { value, message: null };
}

/** 余额与积分都用阈值：余额是「至少保留」，账户积分是表盘满量程；按数据形状判定，不绑定 agent id。 */
function supportsThreshold(agent: AgentSnapshot): boolean {
  if (agent.toolId === QUOTA_TOOL_ID) return false;
  return agent.primary.kind === 'absolute'
    || (agent.primary.kind === 'ratio' && agent.primary.unit === 'point' && agent.primary.remaining !== null);
}

function isCredits(agent: AgentSnapshot): boolean {
  return agent.primary.unit === 'point';
}

/** 周期阈值优先，其次纯数值阈值；两者都没有时为空 */
function cycleOf(settings: AppSettings, agentId: string): CreditThreshold | null {
  const cycle = settings.credits?.creditThresholds?.[agentId];
  if (cycle) return cycle;
  const plain = settings.balanceThresholds[agentId];
  return typeof plain === 'number' && plain > 0 ? { value: plain, period: 'month' } : null;
}

function thresholdTextFor(settings: AppSettings, list: readonly AgentSnapshot[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const agent of list) {
    if (!supportsThreshold(agent)) continue;
    const hasOverride = Object.prototype.hasOwnProperty.call(settings.balanceThresholds, agent.id);
    const value = settings.credits?.creditThresholds?.[agent.id]?.value ?? (hasOverride ? settings.balanceThresholds[agent.id] : agent.primary.kind === 'absolute' ? agent.primary.threshold : null);
    out[agent.id] = value == null ? '' : String(value);
  }
  return out;
}

function GroupIcon({ kind }: { kind: 'rocket' | 'database' | 'shield' }) {
  const common = { viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true as const };
  if (kind === 'rocket') {
    return (
      <svg {...common}>
        <path d="M12.6 3.2c2.2 1 3.8 3.4 3.8 6.1l-3.2 3.2H9.4L6.2 9.3c0-2.7 1.6-5.1 3.8-6.1l1.3-.7 1.3.7Z" />
        <circle cx="11.3" cy="7.6" r="1.35" />
        <path d="M9.4 12.5 6.8 15l2.7-1M13.2 12.5 15.8 15l-2.7-1M10.2 15.1l1.1 2.3 1.1-2.3" />
      </svg>
    );
  }
  if (kind === 'database') {
    return (
      <svg {...common}>
        <ellipse cx="10" cy="4.6" rx="6.4" ry="2.3" />
        <path d="M3.6 4.6v5.4c0 1.3 2.9 2.3 6.4 2.3s6.4-1 6.4-2.3V4.6M3.6 10v5.2c0 1.3 2.9 2.3 6.4 2.3s6.4-1 6.4-2.3V10" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M10 2.4 16.3 4.7v5.1c0 3.7-2.6 6.2-6.3 7.7-3.7-1.5-6.3-4-6.3-7.7V4.7L10 2.4Z" />
      <path d="m7.6 9.7 1.7 1.7 3.2-3.5" />
    </svg>
  );
}

function ChevronDown() {
  return (
    <svg className="sw-select__chevron" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5.5 7.8 4.5 4.4 4.5-4.4" />
    </svg>
  );
}

/** 悬浮在主仪表台之上的液体玻璃设置窗口；七项设置全部为可交互的真实控件。 */
export function SettingsPage({ agents, onClose, onSaved }: SettingsPageProps) {
  const initialAgents = useRef(agents);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [original, setOriginal] = useState<AppSettings | null>(null);
  const [agentList, setAgentList] = useState<readonly AgentSnapshot[]>(agents ?? []);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [thresholdText, setThresholdText] = useState<Record<string, string>>({});
  const [thresholdErrors, setThresholdErrors] = useState<Record<string, string | null>>({});
  const dialogRef = useRef<HTMLElement>(null);
  const isElectron = navigator.userAgent.includes('Electron');

  useEffect(() => {
    let active = true;
    void Promise.all([
      getSettings(),
      initialAgents.current ? Promise.resolve(null) : getSnapshot(),
    ])
      .then(([nextSettings, snapshot]) => {
        if (!active) return;
        const list = initialAgents.current ?? snapshot?.agents ?? [];
        setSettings(nextSettings);
        setOriginal(nextSettings);
        setAgentList(list);
        setThresholdText(thresholdTextFor(nextSettings, list));
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : '设置读取失败');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const close = useCallback(() => {
    if (!onClose || closing) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) onClose();
    else setClosing(true);
  }, [closing, onClose]);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [close]);

  useEffect(() => {
    if (!closing) return;
    const exitAnimation = dialogRef.current?.getAnimations().find((animation) =>
      animation instanceof CSSAnimation && animation.animationName === 'sw-window-out');
    if (!exitAnimation) { onClose?.(); return; }
    // Finish closing if a motion preference change cancels the animation.
    let active = true;
    const finish = () => { if (active) onClose?.(); };
    void exitAnimation.finished.then(finish, finish);
    return () => { active = false; };
  }, [closing, onClose]);

  const update = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    setSettings((current) => current ? { ...current, [key]: value } : current);
    setSaved(false);
    setError(null);
  };

  const dirty = settings !== null && JSON.stringify(settings) !== JSON.stringify(original);
  const hasErrors = Object.values(thresholdErrors).some(Boolean) || !isQuotaSources(settings?.quotaSources ?? []);
  const balanceAgents = agentList.filter(supportsThreshold);

  const onThresholdChange = (agentId: string, raw: string) => {
    setThresholdText((current) => ({ ...current, [agentId]: raw }));
    const parsed = parseThreshold(raw);
    setThresholdErrors((current) => ({ ...current, [agentId]: parsed.message }));
    if (parsed.message === null && settings) {
      update('balanceThresholds', { ...settings.balanceThresholds, [agentId]: parsed.value });
      // 纯数值阈值同时写入周期配置（默认自然月），否则清掉周期，避免残留下限
      const credits = settings.credits ?? {};
      const thresholds = { ...(credits.creditThresholds ?? {}) };
      if (parsed.value === null) delete thresholds[agentId];
      else thresholds[agentId] = { value: parsed.value, period: thresholds[agentId]?.period ?? 'month',
        ...(thresholds[agentId]?.period === 'custom' ? { days: thresholds[agentId]?.days ?? 7 } : {}) };
      update('credits', { ...credits, creditThresholds: thresholds });
    }
  };

  const onCycleChange = (agentId: string, period: CreditPeriod, days?: number) => {
    if (!settings) return;
    const credits = settings.credits ?? {};
    const thresholds = { ...(credits.creditThresholds ?? {}) };
    // 只改周期时保留已填数值；还没有数值就先不建周期条目
    const text = thresholdText[agentId] ?? '';
    const value = Number(text);
    const base = Number.isFinite(value) && value > 0 ? value : thresholds[agentId]?.value;
    if (base === undefined) return;
    thresholds[agentId] = { value: base, period, ...(period === 'custom' ? { days: days ?? 7 } : {}) };
    update('credits', { ...credits, creditThresholds: thresholds });
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!settings || hasErrors) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const changes = { ...settings };
      // A native close dialog may have remembered a choice while this form was open.
      if (changes.closeAction === original?.closeAction) delete changes.closeAction;
      const next = await putSettings(changes);
      setSettings(next);
      setOriginal(next);
      setThresholdText(thresholdTextFor(next, agentList));
      setThresholdErrors({});
      setSaved(true);
      onSaved?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '设置保存失败');
    } finally {
      setSaving(false);
    }
  };

  const cancel = () => {
    if (!original) return;
    setSettings({ ...original });
    setThresholdText(thresholdTextFor(original, agentList));
    setThresholdErrors({});
    setSaved(false);
    setError(null);
  };

  const statusText = settings && (error ?? (saved ? '已保存' : dirty && !saving ? '未保存' : null));
  const statusTone = error ? 'is-error' : dirty ? 'is-dirty' : 'is-saved';

  return (
    <div className="settings-stage" data-closing={closing || undefined}>
      <div className="settings-scrim" onClick={close} aria-hidden="true" />
      <section className="settings-window" ref={dialogRef} inert={closing} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="sw-title">
        <header className="sw-header">
          <span className="sw-title-icon" aria-hidden="true">
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <path d="M3.4 6.4h6.2M13.6 6.4h3M3.4 13.6h3M10.4 13.6h6.2" />
              <circle cx="11.6" cy="6.4" r="2" /><circle cx="8.4" cy="13.6" r="2" />
            </svg>
          </span>
          <h1 className="sw-title" id="sw-title">设置</h1>
          <button className="sw-close" type="button" onClick={close} aria-label="关闭设置" title="关闭">
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="m6.4 6.4 7.2 7.2M13.6 6.4l-7.2 7.2" />
            </svg>
          </button>
        </header>

        <form className="sw-form" onSubmit={save}>
          <div className="sw-body">
            {loading ? (
              <div className="sw-message" role="status">正在读取设置…</div>
            ) : !settings ? (
              <div className="sw-message sw-message--error" role="alert">
                <p>{error ?? '设置不可用'}</p>
                <button className="sw-btn sw-btn--ghost" type="button" onClick={() => window.location.reload()}>重新读取</button>
              </div>
            ) : (
              <>
                <section className="sw-group">
                  <div className="sw-group__head">
                    <span className="sw-group__icon" aria-hidden="true"><GroupIcon kind="rocket" /></span>
                    <div>
                      <h2 className="sw-group__title">启动与窗口</h2>
                    </div>
                  </div>

                  <div className="sw-row settings-row">
                    <div className="sw-row__text">
                      <div className="sw-row__label">登录时显示</div>
                    </div>
                    <div className="sw-row__control">
                      <div className="sw-segment" role="radiogroup" aria-label="登录时显示">
                        <label>
                          <input type="radio" name="startup" checked={settings.startupMode === 'tray'} onChange={() => update('startupMode', 'tray')} />
                          <span>仅托盘</span>
                        </label>
                        <label>
                          <input type="radio" name="startup" checked={settings.startupMode === 'manual'} onChange={() => update('startupMode', 'manual')} />
                          <span>主窗口</span>
                        </label>
                      </div>
                    </div>
                  </div>

                  <div className="sw-row settings-row">
                    <div className="sw-row__text">
                      <div className="sw-row__label">显示方式</div>
                    </div>
                    <div className="sw-row__control">
                      <div className="sw-select">
                        <select aria-label="显示方式" value={settings.displayMode}
                          onChange={(event) => update('displayMode', event.target.value as AppSettings['displayMode'])}>
                          <option value="browser">浏览器</option>
                          <option value="window">桌面窗口</option>
                        </select>
                        <ChevronDown />
                      </div>
                    </div>
                  </div>

                  <label className="sw-row settings-row">
                    <div className="sw-row__text"><div className="sw-row__label">关闭桌面窗口时</div></div>
                    <span className="sw-select">
                      <select value={settings.closeAction ?? 'ask'}
                        onChange={(event) => update('closeAction', event.target.value as AppSettings['closeAction'])}>
                        <option value="ask">每次询问</option>
                        <option value="tray">收进托盘</option>
                        <option value="quit">退出应用</option>
                      </select>
                      <ChevronDown />
                    </span>
                  </label>
                  <label className="sw-row settings-row">
                    <div className="sw-row__text">
                      <div className="sw-row__label">开机自启</div>
                      {!isElectron && <p className="sw-row__desc">仅桌面版可用</p>}
                    </div>
                    <div className="sw-row__control">
                      <input className="sw-check" type="checkbox" aria-label="开机自启" checked={settings.autostart}
                        disabled={!isElectron} onChange={(event) => update('autostart', event.target.checked)} />
                    </div>
                  </label>

                  <label className="sw-row settings-row">
                    <div className="sw-row__text">
                      <div className="sw-row__label">窗口置顶</div>
                    </div>
                    <div className="sw-row__control">
                      <input className="sw-check" type="checkbox" aria-label="窗口置顶" checked={settings.alwaysOnTop}
                        onChange={(event) => update('alwaysOnTop', event.target.checked)} />
                    </div>
                  </label>
                </section>

                <section className="sw-group">
                  <div className="sw-group__head">
                    <span className="sw-group__icon" aria-hidden="true"><GroupIcon kind="database" /></span>
                    <div>
                      <h2 className="sw-group__title">数据与刷新</h2>
                    </div>
                  </div>

                  <div className="sw-row settings-row">
                    <div className="sw-row__text">
                      <div className="sw-row__label">刷新间隔</div>
                      <p className="sw-row__desc">窗口重新聚焦时仍会立即刷新</p>
                    </div>
                    <div className="sw-row__control">
                      <div className="sw-select">
                        <select aria-label="刷新间隔" value={settings.refreshIntervalSec}
                          onChange={(event) => update('refreshIntervalSec', Number(event.target.value) as AppSettings['refreshIntervalSec'])}>
                          <option value={30}>30 秒</option>
                          <option value={60}>60 秒</option>
                          <option value={120}>120 秒</option>
                        </select>
                        <ChevronDown />
                      </div>
                    </div>
                  </div>

                  <div className="sw-row settings-row">
                    <div className="sw-row__text">
                      <div className="sw-row__label">Token 默认口径</div>
                      <p className="sw-row__desc">自动跟随额度窗口，无起点时统计本周</p>
                    </div>
                    <div className="sw-row__control">
                      <div className="sw-select">
                        <select aria-label="Token 默认口径" value={settings.tokenCounterPeriod}
                          onChange={(event) => update('tokenCounterPeriod', event.target.value as AppSettings['tokenCounterPeriod'])}>
                          <option value="auto">自动</option>
                          <option value="window">本窗口</option>
                          <option value="day">今日</option>
                          <option value="week">本周</option>
                        </select>
                        <ChevronDown />
                      </div>
                    </div>
                  </div>
                </section>

                <section className="sw-group">
                  <div className="sw-group__head">
                    <span className="sw-group__icon" aria-hidden="true"><GroupIcon kind="shield" /></span>
                    <div>
                      <h2 className="sw-group__title">余额与积分阈值</h2>
                      <p className="sw-group__desc">余额阈值是最低参考线，账户积分阈值是表盘满量程。账户积分留空时使用套餐总量。</p>
                    </div>
                  </div>

                  {balanceAgents.length === 0 ? (
                    <div className="sw-row settings-row">
                      <div className="sw-row__text">
                        <div className="sw-row__label">暂无可设阈值的额度</div>
                      </div>
                    </div>
                  ) : balanceAgents.map((agent) => {
                    if (agent.primary.kind !== 'absolute' && agent.primary.kind !== 'ratio') return null;
                    const invalid = Boolean(thresholdErrors[agent.id]);
                    const credits = isCredits(agent);
                    const account = agent.primary.kind === 'ratio';
                    return (
                      <div className="sw-row settings-row" key={agent.id}>
                        <div className="sw-row__text">
                          <div className="sw-row__label">{agent.name}{credits ? ' · 积分' : ''}</div>
                          <p className="sw-row__desc">
                            {agent.primary.kind === 'ratio' ? `剩余积分 ${agent.primary.remaining?.toFixed(2) ?? '—'} pt` : `${credits ? '已用' : '当前余额'} ${credits ? agent.primary.value.toFixed(1) : agent.primary.value.toFixed(2)} ${credits ? 'pt' : agent.primary.unit.toUpperCase()}`}
                            {agent.primary.kind === 'ratio' && agent.primary.limit !== null && ` · 套餐总量 ${agent.primary.limit} pt`}
                          </p>
                        </div>
                        <div className="sw-row__control sw-threshold-control">
                          {credits && !account && (
                            <>
                              <div className="sw-select">
                                <select aria-label={`${agent.name} 阈值滚动周期`}
                                  value={cycleOf(settings, agent.id)?.period ?? 'month'}
                                  onChange={(event) => onCycleChange(agent.id, event.target.value as CreditPeriod)}>
                                  <option value="day">每日</option>
                                  <option value="week">每周</option>
                                  <option value="month">每月</option>
                                  <option value="custom">自定义天数</option>
                                </select>
                                <ChevronDown />
                              </div>
                              {cycleOf(settings, agent.id)?.period === 'custom' && (
                                <div className="sw-number__field sw-days-field">
                                  <input type="number" min={1} max={365} inputMode="numeric"
                                    aria-label={`${agent.name} 自定义周期天数`}
                                    value={cycleOf(settings, agent.id)?.days ?? 7}
                                    onChange={(event) => onCycleChange(agent.id, 'custom', Number(event.target.value))} />
                                  <div className="sw-number__unit">天</div>
                                </div>
                              )}
                            </>
                          )}
                          <div className={`sw-number ${invalid ? 'is-invalid' : ''}`}>
                            <div className="sw-number__field">
                              <input
                                type="text"
                                inputMode="decimal"
                                aria-label={`${agent.name} ${credits ? '积分' : '余额'}阈值`}
                                aria-invalid={invalid}
                                aria-describedby={invalid ? `sw-threshold-error-${agent.id}` : undefined}
                                value={thresholdText[agent.id] ?? ''}
                                placeholder="未设置"
                                onChange={(event) => onThresholdChange(agent.id, event.target.value)}
                              />
                              <div className="sw-number__unit">{credits ? 'PT' : agent.primary.unit.toUpperCase()}</div>
                            </div>
                            {invalid && (
                              <div className="sw-number__error" id={`sw-threshold-error-${agent.id}`} role="alert">
                                {thresholdErrors[agent.id]}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </section>

                <CreditsSection settings={settings} onChange={(credits) => update('credits', credits)} />
                <QuotaSourcesSection sources={settings.quotaSources} onChange={(sources) => update('quotaSources', sources)} disabled={saving} />
              </>
            )}
          </div>

          <footer className="sw-footer">
            <div className={`sw-status settings-feedback ${statusTone}`} aria-live="polite">
              {statusText && <><span className="sw-status__dot" aria-hidden="true" /><span>{statusText}</span></>}
            </div>
            <button className="sw-btn sw-btn--ghost" type="button" onClick={cancel} disabled={!dirty || saving}>取消</button>
            <button className="sw-btn sw-btn--primary" type="submit" disabled={saving || !dirty || hasErrors}>{saving ? '保存中…' : '保存'}</button>
          </footer>
        </form>
      </section>
    </div>
  );
}
