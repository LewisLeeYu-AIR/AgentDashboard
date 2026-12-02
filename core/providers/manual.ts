// manual provider（M1-5）：手填数据兜底通道（docs/02 §4.2）。
// manual.json 落在 %APPDATA%/AgentDashboard/manual.json，改文件后下一次读取即生效。
// source 必须如实为 'manual'，新鲜度阈值由 renderer 收紧为 10/30 分钟。
import { readFileSync } from 'node:fs';
import type { AgentSnapshot, ManualEntry, Metric, SnapshotSet } from '../types.js';
import { isManualFile } from '../guards.js';
import { QUOTA_ID_PREFIX } from '../quota-sources.js';

type SnapshotError = SnapshotSet['errors'][number];

export interface ManualReadResult {
  entries: Map<string, ManualEntry>;
  errors: SnapshotError[];
}

export function readManualEntries(path: string | null): ManualReadResult {
  const empty: ManualReadResult = { entries: new Map(), errors: [] };
  if (!path) return empty;
  const invalid = (message: string): ManualReadResult => ({
    entries: new Map(),
    errors: [{ agentId: '(manual)', code: 'manual-invalid', message }],
  });
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // 仅「文件不存在」= 未使用手动通道，不是错误；读不了（权限、占用）必须可见
    if (code === 'ENOENT') return empty;
    return invalid(`manual.json 无法读取（${code ?? '读取失败'}），已忽略全部条目`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // 语法错误与结构错误同样上报：手填数据失效时用户要知道，而不是悄悄退回其他来源
    return invalid('manual.json 不是合法 JSON，已忽略全部条目');
  }
  if (!isManualFile(raw)) {
    return invalid('manual.json 结构不符合 ManualEntry 契约，已忽略全部条目');
  }
  for (const [id, entry] of Object.entries(raw)) {
    if (!id.startsWith(QUOTA_ID_PREFIX)) empty.entries.set(id, entry);
  }
  return empty;
}

/** 手动条目 → 快照：health 恒为 ok（录入即认为数据有效），年龄由 fetchedAt 表达 */
export function manualToSnapshot(id: string, entry: ManualEntry, label: string): AgentSnapshot {
  return {
    id,
    name: label,
    health: 'ok',
    primary: entry.primary as Metric,
    secondary: entry.secondary ?? null,
    burn: entry.burn ?? null,
    reset: entry.reset ?? null,
    fetchedAt: entry.updatedAt,
    source: 'manual',
  };
}
