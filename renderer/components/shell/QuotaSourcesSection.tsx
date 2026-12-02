import { useState } from 'react';
import { MAX_QUOTA_SOURCES, QUOTA_TEMPLATES, QUOTA_UNITS, QUOTA_WINDOWS, quotaSourceError,
  type QuotaSource } from '../../../core/quota-sources';
import { testQuotaSource } from '../../api';
import { metricAria, shortWindowLabel, unitLabel } from '../../lib/format';
import { presentAgent } from '../../lib/agent-presentation';

function templateFields(template: QuotaSource['template']): Partial<QuotaSource> {
  if (template === 'new-api') return { userId: '', quotaPerUnit: 500_000 };
  if (template === 'json') return { unit: 'usd', valuePath: 'data.remaining' };
  return {};
}

function QuotaSourceEditor({ source, onChange, onRemove, disabled }: {
  source: QuotaSource;
  onChange: (source: QuotaSource) => void;
  onRemove: () => void;
  disabled: boolean;
}) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ key: string; message: string } | null>(null);
  const key = JSON.stringify(source);
  const error = quotaSourceError(source);
  const edit = (patch: Partial<QuotaSource>) => onChange({ ...source, ...patch });
  const test = async () => {
    setTesting(true);
    setResult(null);
    try {
      const snapshot = presentAgent(await testQuotaSource(source));
      const message = snapshot.health === 'ok'
        ? `查询成功 · ${metricAria(snapshot.primary)}`
        : snapshot.degraded ?? '未取得额度';
      setResult({ key, message });
    } catch (cause) {
      setResult({ key, message: cause instanceof Error ? cause.message : '查询失败' });
    } finally { setTesting(false); }
  };

  return <fieldset className="sw-quota-source" disabled={disabled}>
    <legend>{source.name.trim() || '新额度来源'}</legend>
    <div className="sw-quota-fields">
      <label>卡片名称<input value={source.name} maxLength={60} onChange={(event) => edit({ name: event.target.value })} /></label>
      <label>查询模板<select value={source.template} onChange={(event) => {
        const template = event.target.value as QuotaSource['template'];
        onChange({ id: source.id, name: source.name, enabled: false, template, url: '', ...templateFields(template) });
      }}>
        {Object.entries(QUOTA_TEMPLATES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label className="sw-quota-wide">{source.template === 'json' ? '额度接口 URL' : '服务地址'}
        <input value={source.url} spellCheck={false} placeholder="https://api.example.com" maxLength={1024}
          onChange={(event) => edit({ url: event.target.value.trim() })} />
      </label>
      <label className={source.template === 'new-api' ? undefined : 'sw-quota-wide'}>
        {source.template === 'new-api' ? '访问令牌环境变量' : 'API Key 环境变量'}{source.template === 'json' ? '（可选）' : ''}
        <input value={source.credentialEnv ?? ''} spellCheck={false} autoComplete="off" placeholder="AGENTDASH_QUOTA_EXAMPLE"
          onChange={(event) => edit({ credentialEnv: event.target.value.trim() || undefined })} />
      </label>
      {source.template === 'new-api' && <>
        <label>用户 ID<input value={source.userId ?? ''} inputMode="numeric" onChange={(event) => edit({ userId: event.target.value })} /></label>
        <label>每美元额度单位<input type="number" min={1} step={1} value={source.quotaPerUnit ?? ''} placeholder="500000"
          onChange={(event) => edit({ quotaPerUnit: event.target.value === '' ? undefined : event.target.valueAsNumber })} /></label>
      </>}
      {source.template === 'json' && <>
        {source.credentialEnv && <label>鉴权请求头<select value={source.authHeader ?? 'bearer'}
          onChange={(event) => edit({ authHeader: event.target.value as QuotaSource['authHeader'] })}>
          <option value="bearer">Authorization · Bearer</option><option value="x-api-key">X-API-Key</option>
        </select></label>}
        <label>额度单位<select value={source.unit} onChange={(event) => {
          const unit = event.target.value as QuotaSource['unit'];
          edit(unit === 'pct' ? { unit, limitPath: undefined } : { unit });
        }}>
          {QUOTA_UNITS.map((unit) => <option key={unit} value={unit}>{['usd', 'cny'].includes(unit) ? unit.toUpperCase() : unitLabel(unit)}</option>)}
        </select></label>
        <label>额度字段含义<select value={source.valueMode ?? 'remaining'}
          onChange={(event) => edit({ valueMode: event.target.value as QuotaSource['valueMode'] })}>
          <option value="remaining">剩余量</option><option value="used">已用量</option>
        </select></label>
        <label>{source.valueMode === 'used' ? '已用量字段' : '剩余量字段'}<input value={source.valuePath ?? ''} spellCheck={false}
          placeholder={source.valueMode === 'used' ? 'data.used' : 'data.remaining'} onChange={(event) => edit({ valuePath: event.target.value.trim() })} /></label>
        {source.unit !== 'pct' && <label>{source.valueMode === 'used' ? '上限字段' : '上限字段（可选）'}<input value={source.limitPath ?? ''} spellCheck={false} placeholder="data.limit"
          onChange={(event) => {
            const limitPath = event.target.value.trim() || undefined;
            edit(limitPath ? { limitPath } : { limitPath, resetsAtPath: undefined, window: undefined });
          }} /></label>}
        {(source.limitPath || source.unit === 'pct') && <>
          <label>额度窗口<select value={source.window ?? 'custom'} onChange={(event) => edit({ window: event.target.value as QuotaSource['window'] })}>
            {QUOTA_WINDOWS.map((window) => <option key={window} value={window}>{shortWindowLabel(window)}</option>)}
          </select></label>
          <label>重置时间字段（可选）<input value={source.resetsAtPath ?? ''} spellCheck={false} placeholder="data.resetsAt"
            onChange={(event) => edit({ resetsAtPath: event.target.value.trim() || undefined })} /></label>
        </>}
      </>}
    </div>
    <div className="sw-quota-actions">
      <label><input type="checkbox" className="sw-check" checked={source.enabled} onChange={(event) => edit({ enabled: event.target.checked })} /> 启用卡片</label>
      <button className="sw-btn sw-btn--ghost" type="button" disabled={testing || Boolean(error)} onClick={() => void test()}>{testing ? '查询中…' : '测试查询'}</button>
      <button className="sw-btn sw-btn--ghost" type="button" onClick={onRemove}>移除</button>
    </div>
    <p className="sw-group__desc" role="status">{error ?? (result?.key === key ? result.message : '')}</p>
  </fieldset>;
}

export function QuotaSourcesSection({ sources = [], onChange, disabled }: {
  sources?: QuotaSource[];
  onChange: (sources: QuotaSource[]) => void;
  disabled: boolean;
}) {
  return <section className="sw-group" aria-labelledby="sw-quota-title">
    <div className="sw-group__head">
      <div>
        <h2 className="sw-group__title" id="sw-quota-title">自定义额度来源</h2>
        <p className="sw-group__desc">启动应用前设置凭据环境变量，此处填写变量名。</p>
      </div>
    </div>
    {sources.map((source) => <QuotaSourceEditor key={source.id} source={source} disabled={disabled}
      onChange={(next) => onChange(sources.map((item) => item.id === source.id ? next : item))}
      onRemove={() => onChange(sources.filter((item) => item.id !== source.id))} />)}
    <button className="sw-btn sw-btn--ghost" type="button" disabled={disabled || sources.length >= MAX_QUOTA_SOURCES}
      onClick={() => onChange([...sources, { id: crypto.randomUUID(), name: '', template: 'json', enabled: false, url: '', ...templateFields('json') }])}>
      添加额度来源
    </button>
  </section>;
}
