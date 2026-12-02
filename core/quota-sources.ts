import type { Unit, WindowKind } from './types.js';

export const QUOTA_TEMPLATES = { 'new-api': 'New API', sub2api: 'Sub2API', json: '自定义 JSON' } as const;
export const MAX_QUOTA_SOURCES = 12;
export const QUOTA_ID_PREFIX = 'quota:';
export const QUOTA_TOOL_ID = 'custom-quota';
export const QUOTA_UNITS = ['usd', 'cny', 'point', 'msg', 'token', 'pct'] as const satisfies readonly Unit[];
export const QUOTA_WINDOWS = ['custom', 'fiveHour', 'weekly', 'monthly'] as const satisfies readonly WindowKind[];

export interface QuotaSource {
  id: string;
  name: string;
  enabled: boolean;
  template: keyof typeof QUOTA_TEMPLATES;
  url: string;
  credentialEnv?: string;
  userId?: string;
  quotaPerUnit?: number;
  authHeader?: 'bearer' | 'x-api-key';
  unit?: typeof QUOTA_UNITS[number];
  valueMode?: 'remaining' | 'used';
  valuePath?: string;
  limitPath?: string;
  resetsAtPath?: string;
  window?: WindowKind;
}

const COMMON_FIELDS = ['id', 'name', 'enabled', 'template', 'url', 'credentialEnv'];
const TEMPLATE_FIELDS: Record<QuotaSource['template'], readonly string[]> = {
  'new-api': ['userId', 'quotaPerUnit'],
  sub2api: [],
  json: ['authHeader', 'unit', 'valueMode', 'valuePath', 'limitPath', 'resetsAtPath', 'window'],
};

export function quotaUrl(value: string): URL | null {
  if (value.length > 1024 || !/^https?:\/\//i.test(value) || /[\s?#\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    // 拦截云元数据、链路本地与未指定地址，保留合法 HTTPS 与本机回环 HTTP（如本地自建 New API / Sub2API）
    if (/^(?:0\.0\.0\.0|169\.254\.\d+\.\d+|\[::\]|\[fe[89ab][0-9a-f]:)/i.test(host)) return null;
    if (url.protocol === 'https:' || ['127.0.0.1', '[::1]'].includes(host)) return url;
  } catch { /* 格式无效 */ }
  return null;
}

function isPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 160 && /^[\w-]+(?:\.[\w-]+)*$/.test(value);
}

export function quotaSourceError(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '额度来源格式无效';
  const source = value as Partial<QuotaSource>;
  const template = source.template;
  if (typeof template !== 'string' || !Object.hasOwn(QUOTA_TEMPLATES, template)) return '请选择额度查询模板';
  if (Object.keys(source).some((key) => !COMMON_FIELDS.includes(key) && !TEMPLATE_FIELDS[template].includes(key))) {
    return '额度来源包含模板不支持的字段';
  }
  if (typeof source.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(source.id)
    || typeof source.enabled !== 'boolean') return '额度来源 ID 或启用状态无效';
  if (typeof source.name !== 'string' || !source.name.trim() || source.name.length > 60
    || /[\x00-\x1f\x7f]/.test(source.name)) return '请输入 1 到 60 个字符的卡片名称';
  if (typeof source.url !== 'string' || !quotaUrl(source.url)) return '请输入 HTTPS 地址或本机回环 HTTP 地址，地址中不要填写凭据、查询参数或片段';
  if ((source.credentialEnv !== undefined || template !== 'json') &&
    (typeof source.credentialEnv !== 'string' || !/^AGENTDASH_QUOTA_[A-Z0-9_]{1,64}$/.test(source.credentialEnv))) {
    return '请输入以 AGENTDASH_QUOTA_ 开头的凭据环境变量名';
  }
  if (template === 'new-api') {
    if (typeof source.userId !== 'string' || !/^[1-9]\d{0,17}$/.test(source.userId)) return '请输入 New API 的数字用户 ID';
    if (source.quotaPerUnit !== undefined &&
      (!Number.isSafeInteger(source.quotaPerUnit) || source.quotaPerUnit <= 0)) return '每美元额度单位必须为正整数';
  }
  if (template === 'json') {
    if (source.authHeader !== undefined && !['bearer', 'x-api-key'].includes(source.authHeader)) return '鉴权请求头无效';
    if (!source.unit || !QUOTA_UNITS.includes(source.unit)) return '请选择额度单位';
    if (source.valueMode !== undefined && !['remaining', 'used'].includes(source.valueMode)) return '额度字段含义无效';
    if (!isPath(source.valuePath)) return '请输入额度字段的点分路径，例如 data.remaining';
    if ([source.limitPath, source.resetsAtPath].some((field) => field !== undefined && !isPath(field))) return '上限或重置时间的字段路径无效';
    if (source.window !== undefined && !QUOTA_WINDOWS.includes(source.window)) return '额度窗口类型无效';
    if (source.unit === 'pct' && source.limitPath !== undefined) return '百分比的上限固定为 100';
    if (source.unit !== 'pct' && !source.limitPath
      && (source.window !== undefined || source.resetsAtPath !== undefined || source.valueMode === 'used')) {
      return '使用已用量、窗口或重置时间时须填写上限字段';
    }
  }
  return null;
}

export function isQuotaSource(value: unknown): value is QuotaSource {
  return quotaSourceError(value) === null;
}

export function isQuotaSources(value: unknown): value is QuotaSource[] {
  return Array.isArray(value) && value.length <= MAX_QUOTA_SOURCES && value.every(isQuotaSource)
    && new Set(value.map((source: QuotaSource) => source.id)).size === value.length;
}
