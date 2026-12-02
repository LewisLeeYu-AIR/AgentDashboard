// 手写类型守卫（docs/02 §2：不引 zod，约 30 行级别解决三个 provider 的校验）
// 规则：字段缺失或类型不符一律判 false，不尝试修复。
import type {
  CreditPeriod, CreditsConfig, CreditThreshold, CreditUsageReading, McpFile, McpServerConfig, WorkbuddyDailyReward,
} from './credits/types.js';
import type {
  AbsoluteMetric,
  AgentSnapshot,
  AppSettings,
  CounterMetric,
  Health,
  HistorySet,
  ManualEntry,
  Metric,
  RatioMetric,
  ResetEligibility,
  ResetStatus,
  SnapshotSet,
  Unit,
  WindowKind,
  WindowMeta,
} from './types.js';
import { isQuotaSources } from './quota-sources.js';
import { groupNamePattern } from './antigravity-quota.js';

type Rec = Record<string, unknown>;

function isRecord(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isIsoString(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(v)) return false;
  return !Number.isNaN(Date.parse(v));
}

const UNITS: readonly Unit[] = ['msg', 'pct', 'usd', 'cny', 'token', 'point'];
const WINDOW_KINDS: readonly WindowKind[] = ['fiveHour', 'weekly', 'monthly', 'custom'];
const HEALTHS: readonly Health[] = ['ok', 'auth-required', 'unreachable', 'no-data'];
const PERIODS: readonly CounterMetric['period'][] = ['window', 'day', 'week'];

function oneOf<T>(v: unknown, list: readonly T[]): v is T {
  return (list as readonly unknown[]).includes(v);
}

export function isWindowMeta(v: unknown): v is WindowMeta {
  return isRecord(v)
    && oneOf(v['kind'], WINDOW_KINDS)
    && (v['durationMs'] === null || isNumber(v['durationMs']))
    && (v['startsAt'] === null || isIsoString(v['startsAt']));
}

export function isRatioMetric(v: unknown): v is RatioMetric {
  return isRecord(v)
    && v['kind'] === 'ratio'
    && isNumber(v['ratio'])
    && (v['remaining'] === null || isNumber(v['remaining']))
    && (v['limit'] === null || isNumber(v['limit']))
    && oneOf(v['unit'], UNITS)
    && (v['resetsAt'] === null || isIsoString(v['resetsAt']))
    && isWindowMeta(v['window']);
}

export function isAbsoluteMetric(v: unknown): v is AbsoluteMetric {
  return isRecord(v)
    && v['kind'] === 'absolute'
    && isNumber(v['value'])
    && oneOf(v['unit'], UNITS)
    && (v['threshold'] === null || isNumber(v['threshold']));
}

export function isCounterMetric(v: unknown): v is CounterMetric {
  return isRecord(v)
    && v['kind'] === 'counter'
    && isNumber(v['value'])
    && v['unit'] === 'token'
    && oneOf(v['period'], PERIODS)
    && (v['periodStart'] === null || isIsoString(v['periodStart']));
}

export function isMetric(v: unknown): v is Metric {
  return isRatioMetric(v) || isAbsoluteMetric(v) || isCounterMetric(v);
}

export function isResetEligibility(v: unknown): v is ResetEligibility {
  return isRecord(v)
    && isNumber(v['count'])
    && typeof v['usable'] === 'boolean'
    && (v['expiresAt'] === null || isIsoString(v['expiresAt']));
}

function isCreditUsageReading(v: unknown): v is CreditUsageReading {
  const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  return isRecord(v) && isNumber(v['used']) && v['used'] >= 0
    && (v['source'] === 'provider' || v['source'] === 'local') && hash(v['scope']) && hash(v['counter']);
}

export function isWorkbuddyDailyReward(v: unknown): v is WorkbuddyDailyReward {
  return isRecord(v) && isNumber(v['amount']) && v['amount'] > 0 && typeof v['claimed'] === 'boolean';
}

function isDatedWorkbuddyDailyReward(v: unknown): boolean {
  return isRecord(v) && isWorkbuddyDailyReward(v) && isIsoString(v['checkedAt']);
}

function validQuotaGroups(groups: unknown): boolean {
  const bucket = (v: unknown) => v === null || (isRecord(v)
    && (v.remainingFraction === null || (isNumber(v.remainingFraction) && v.remainingFraction >= 0 && v.remainingFraction <= 1))
    && (v.resetsAt === null || isIsoString(v.resetsAt)));
  return groups === undefined || (Array.isArray(groups) && groups.length > 0
    && groups.every(g => isRecord(g) && typeof g.name === 'string' && groupNamePattern.test(g.name)
      && bucket(g.fiveHour) && bucket(g.weekly)));
}

export function isAgentSnapshot(v: unknown): v is AgentSnapshot {
  return isRecord(v)
    && typeof v['id'] === 'string'
    && typeof v['name'] === 'string'
    && oneOf(v['health'], HEALTHS)
    && (v['hasReading'] === undefined || v['hasReading'] === false)
    && isMetric(v['primary'])
    && (v['secondary'] === null || isMetric(v['secondary']))
    && validQuotaGroups(v['quotaGroups'])
    && (v['burn'] === null || isCounterMetric(v['burn']))
    && (v['reset'] === null || isResetEligibility(v['reset']))
    && (v['resetStatus'] === undefined || isResetStatus(v['resetStatus']))
    && isIsoString(v['fetchedAt'])
    && (v['refreshIntervalSec'] === undefined || v['refreshIntervalSec'] === 18000 || v['refreshIntervalSec'] === 86400)
    && (v['creditUsage'] === undefined || isCreditUsageReading(v['creditUsage']))
    && (v['workbuddyDailyReward'] === undefined || isDatedWorkbuddyDailyReward(v['workbuddyDailyReward']))
    && (v['source'] === 'api' || v['source'] === 'manual' || v['source'] === 'mock')
    && (v['degraded'] === undefined || v['degraded'] === null || typeof v['degraded'] === 'string');
}

export function isResetStatus(v: unknown): v is ResetStatus {
  if (!isRecord(v) || !oneOf(v['health'], HEALTHS) || !isIsoString(v['fetchedAt'])) return false;
  const dates = (x: unknown) => Array.isArray(x) && x.every(isIsoString);
  return (v['health'] === 'ok'
    ? dates(v['fiveHourExpiresAt']) && dates(v['weeklyExpiresAt'])
    : v['fiveHourExpiresAt'] === null && v['weeklyExpiresAt'] === null)
    && (v['note'] === undefined || typeof v['note'] === 'string');
}

export function isSnapshotSet(v: unknown): v is SnapshotSet {
  if (!isRecord(v) || !Array.isArray(v['agents']) || !isIsoString(v['fetchedAt'])) return false;
  if (!Array.isArray(v['errors'])) return false;
  return v['agents'].every(isAgentSnapshot)
    && v['errors'].every((e) =>
      isRecord(e) && typeof e['agentId'] === 'string'
      && typeof e['code'] === 'string' && typeof e['message'] === 'string');
}

export function isHistorySet(v: unknown): v is HistorySet {
  return isRecord(v) && isIsoString(v['fetchedAt'])
    && (v['error'] === null || typeof v['error'] === 'string')
    && Array.isArray(v['agents']) && v['agents'].every((agent) =>
      isRecord(agent) && typeof agent['agentId'] === 'string'
      && Array.isArray(agent['points']) && agent['points'].every((point) =>
        isRecord(point) && isIsoString(point['fetchedAt']) && isMetric(point['primary']) && validQuotaGroups(point['quotaGroups'])
        && (point['source'] === 'api' || point['source'] === 'manual')
        && (point['tokenPeriod'] === null || oneOf(point['tokenPeriod'], PERIODS))
        && (point['creditUsage'] === undefined || isCreditUsageReading(point['creditUsage']))));
}

const REFRESH_INTERVALS: readonly AppSettings['refreshIntervalSec'][] = [30, 60, 120];
const TOKEN_PERIODS: readonly AppSettings['tokenCounterPeriod'][] = ['auto', 'window', 'day', 'week'];

export function isAppSettings(v: unknown): v is AppSettings {
  return isRecord(v)
    && (v['startupMode'] === 'tray' || v['startupMode'] === 'manual')
    && typeof v['autostart'] === 'boolean'
    && (v['displayMode'] === 'window' || v['displayMode'] === 'browser')
    && typeof v['alwaysOnTop'] === 'boolean'
    && (v['closeAction'] === undefined || oneOf(v['closeAction'], ['ask', 'tray', 'quit']))
    && oneOf(v['refreshIntervalSec'], REFRESH_INTERVALS)
    && isRecord(v['balanceThresholds'])
    && Object.values(v['balanceThresholds']).every((t) => t === null || isNumber(t))
    && oneOf(v['tokenCounterPeriod'], TOKEN_PERIODS)
    && (v['credits'] === undefined || isCreditsConfig(v['credits']))
    && (v['quotaSources'] === undefined || isQuotaSources(v['quotaSources']));
}

const CREDIT_PERIODS: readonly CreditPeriod[] = ['day', 'week', 'month', 'custom'];

export function isCreditThreshold(v: unknown): v is CreditThreshold {
  if (!isRecord(v) || !isNumber(v['value']) || v['value'] <= 0 || !oneOf(v['period'], CREDIT_PERIODS)) return false;
  if (v['period'] !== 'custom') return v['days'] === undefined;
  return isNumber(v['days']) && Number.isInteger(v['days']) && v['days'] >= 1 && v['days'] <= 365;
}

export function isCreditThresholds(v: unknown): v is Record<string, CreditThreshold> {
  return isRecord(v) && Object.values(v).every(isCreditThreshold);
}

function isStringMap(v: unknown): boolean {
  return isRecord(v) && Object.values(v).every((x) => typeof x === 'string');
}

function isCreditBinding(v: unknown): boolean {
  return isRecord(v)
    && typeof v['server'] === 'string' && v['server'].trim() !== ''
    && (v['tool'] === undefined || typeof v['tool'] === 'string')
    && (v['args'] === undefined || isRecord(v['args']));
}

export function isCreditsConfig(v: unknown): v is CreditsConfig {
  return isRecord(v)
    && (v['workbuddy'] === undefined || isCreditBinding(v['workbuddy']))
    && (v['refreshIntervals'] === undefined || (isRecord(v['refreshIntervals'])
      && Object.entries(v['refreshIntervals']).every(([id, interval]) =>
        id === 'workbuddy' && (interval === 18000 || interval === 86400))))
    && (v['localFallback'] === undefined || typeof v['localFallback'] === 'boolean')
    && (v['creditThresholds'] === undefined || isCreditThresholds(v['creditThresholds']));
}

/** mcp.json 服务条目；type 缺省为 stdio */
export function isMcpServer(v: unknown): v is McpServerConfig {
  if (!isRecord(v)) return false;
  if (v['type'] === 'http' || v['type'] === 'sse') {
    return typeof v['url'] === 'string' && /^https?:\/\//.test(v['url'])
      && (v['headers'] === undefined || isStringMap(v['headers']));
  }
  const command = typeof v['command'] === 'string' ? [v['command']] : v['command'];
  return Array.isArray(command) && command.length > 0 && command.every((c) => typeof c === 'string' && c !== '')
    && (v['args'] === undefined || Array.isArray(v['args']))
    && (v['env'] === undefined || isStringMap(v['env']));
}

export function isMcpFile(v: unknown): v is McpFile {
  return isRecord(v) && isRecord(v['mcpServers'])
    && Object.values(v['mcpServers']).every(isMcpServer);
}

export function isManualEntry(v: unknown): v is ManualEntry {
  return isRecord(v)
    && isMetric(v['primary'])
    && (v['secondary'] === undefined || v['secondary'] === null || isMetric(v['secondary']))
    && (v['burn'] === undefined || v['burn'] === null || isCounterMetric(v['burn']))
    && (v['reset'] === undefined || v['reset'] === null || isResetEligibility(v['reset']))
    && isIsoString(v['updatedAt']);
}

/** manual.json 整文件：agentId → 条目 */
export function isManualFile(v: unknown): v is Record<string, ManualEntry> {
  return isRecord(v) && Object.values(v).every(isManualEntry);
}
