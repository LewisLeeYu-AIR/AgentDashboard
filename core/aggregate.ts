// 聚合层（docs/02 §4.3 调用隔离）：
// - 全部活跃 provider 并发执行 probe() → read()，Promise.allSettled 收敛
// - 每 provider 10s 超时；失败/超时映射为 health + errors，其余 agent 照常返回
// - 自动 provider 健康时优先于同 id 的 manual 记录；失败或无数据才回退 manual
// - fetchedAt 是本次聚合完成时间，与单个 provider 的成败无关
import type {
  AgentSnapshot,
  Health,
  ProviderReadOptions,
  SnapshotSet,
  UsageProvider,
} from './types.js';
import { normalizeSnapshot, type SnapshotError } from './normalize.js';
import { readManualEntries, manualToSnapshot } from './providers/manual.js';
import { AGENT_LABELS } from './providers/index.js';
import { createPlaceholderSnapshot } from './snapshot.js';

const PROVIDER_TIMEOUT_MS = 15_000;
const MESSAGE_LIMIT = 200;

export interface AggregateInput extends ProviderReadOptions {
  providers: readonly UsageProvider[];
  /** manual.json 路径；null 表示禁用手动通道 */
  manualPath?: string | null;
  /** 退避中的 provider：跳过读取，优先复用 carry 里的旧快照 */
  skip?: ReadonlySet<string>;
  /** 上次聚合的各 agent 快照（退避期间沿用，fetchedAt 保持旧值以表达年龄） */
  carry?: ReadonlyMap<string, AgentSnapshot>;
  now?: () => number;
  /** 单 provider 超时（默认 10s；测试注入用） */
  providerTimeoutMs?: number;
  /** 每个 provider 的读取成败（退避跳过的不回调），供退避记录 */
  onProviderResult?: (providerId: string, ok: boolean) => void;
}

function classifyProviderError(reason: unknown): SnapshotError['code'] {
  if (reason instanceof Error && (reason.name === 'TimeoutError' || reason.name === 'AbortError')) {
    return 'provider-timeout';
  }
  return 'provider-error';
}

function messageOf(reason: unknown): string {
  const text = reason instanceof Error ? reason.message : String(reason);
  return text.slice(0, MESSAGE_LIMIT);
}

/** 超时：signal 传给 provider，同时兜底 race（provider 不响应 signal 也不拖垮整体） */
async function readWithTimeout(
  provider: UsageProvider,
  timeoutMs: number,
  nowIso: () => string,
  options: ProviderReadOptions,
): Promise<{ snapshot: AgentSnapshot; probeReason?: string }> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const err = new Error(`${provider.id} probe/read timeout`);
      err.name = 'TimeoutError';
      reject(err);
    }, timeoutMs);
  });
  try {
    const operation = async () => {
      const probe = await provider.probe();
      // 探测可能不支持取消；超时后迟到的结果不能再启动 read。
      controller.signal.throwIfAborted();
      if (!probe.ok) {
        const health = probe.health ?? 'no-data';
        return {
          snapshot: createPlaceholderSnapshot(provider.id, provider.label, health, nowIso()),
          probeReason: messageOf(probe.reason ?? `${provider.id} 探测返回 ${health}`),
        };
      }
      return { snapshot: await provider.read(controller.signal, options) };
    };
    return await Promise.race([operation(), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function aggregate(input: AggregateInput): Promise<SnapshotSet> {
  const now = input.now ?? Date.now;
  const nowIso = (): string => new Date(now()).toISOString();
  const timeoutMs = input.providerTimeoutMs ?? PROVIDER_TIMEOUT_MS;
  const errors: SnapshotError[] = [];
  const agents: AgentSnapshot[] = [];

  const active = input.providers.filter((p) => !input.skip?.has(p.id));
  const settled = await Promise.allSettled(active.map((p) => readWithTimeout(p, timeoutMs, nowIso, {
    tokenCounterPeriod: input.tokenCounterPeriod ?? 'auto',
  })));

  const manual = readManualEntries(input.manualPath ?? null);
  errors.push(...manual.errors);

  /** 自动读取不可用：优先 manual，没有 manual 则保留占位快照 */
  const fallback = (provider: UsageProvider, health: Exclude<Health, 'ok'>): void => {
    // The CLI follows the current login, so a failed lookup cannot establish ownership of old readings.
    const old = provider.id === 'antigravity' ? undefined : input.carry?.get(provider.id);
    // 占位快照（hasReading=false）不是读数，不能当作「上次读数」沿用
    if (old && old.source !== 'mock' && old.hasReading !== false) {
      agents.push({ ...old, health, degraded: 'Latest query failed; retaining previous reading' });
      return;
    }
    const entry = manual.entries.get(provider.id);
    if (entry) {
      agents.push(manualToSnapshot(provider.id, entry, provider.label));
      errors.push({
        agentId: provider.id,
        code: 'manual-fallback',
        message: `${provider.id} 自动读取不可用，已回退手动录入`,
      });
      return;
    }
    agents.push(createPlaceholderSnapshot(provider.id, provider.label, health, nowIso()));
  };

  let i = 0;
  for (const provider of input.providers) {
    // 退避中的 provider：沿用旧快照；没有旧快照时如实报错，不编数据
    if (input.skip?.has(provider.id)) {
      const carried = input.carry?.get(provider.id);
      if (carried) {
        agents.push(carried);
      } else {
        errors.push({
          agentId: provider.id,
          code: 'provider-backoff',
          message: `${provider.id} 退避中且无历史快照`,
        });
        fallback(provider, 'no-data');
      }
      continue;
    }
    const result = settled[i++];
    if (result.status === 'fulfilled') {
      const { snapshot, errors: normErrors } = normalizeSnapshot(result.value.snapshot);
      errors.push(...normErrors);
      input.onProviderResult?.(provider.id, snapshot.health === 'ok');
      if (snapshot.health === 'ok') {
        agents.push(snapshot);
        // 部分成功（如额度接口失败但本地 token 通道可用）：保留快照，但如实记录降级原因
        if (snapshot.degraded) {
          errors.push({
            agentId: provider.id,
            code: 'provider-degraded',
            message: snapshot.degraded,
          });
        }
        continue;
      }
      // health 非 ok：保留该 provider 的健康态；有 manual 则用 manual 替换，避免同 id 两条
      errors.push({
        agentId: provider.id,
        code: `provider-${snapshot.health}`,
        message: result.value.probeReason ?? snapshot.degraded
          ?? `${provider.id} 本次读取返回 ${snapshot.health}`,
      });
      if (!snapshot.quotaGroups && (manual.entries.has(provider.id)
        || (provider.id !== 'antigravity' && input.carry?.has(provider.id)))) {
        fallback(provider, snapshot.health);
      } else {
        agents.push(snapshot);
      }
    } else {
      errors.push({
        agentId: provider.id,
        code: classifyProviderError(result.reason),
        message: messageOf(result.reason),
      });
      input.onProviderResult?.(provider.id, false);
      fallback(provider, 'unreachable');
    }
  }

  // 只存在于 manual.json 的 agent（无自动 provider）：直接上表盘
  const known = new Set(input.providers.map((p) => p.id));
  for (const [id, entry] of [...manual.entries].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (id !== 'qoder' && !known.has(id)) {
      agents.push(manualToSnapshot(id, entry, AGENT_LABELS[id] ?? id));
    }
  }

  return { agents, fetchedAt: nowIso(), errors };
}
