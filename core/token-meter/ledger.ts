import { open, mkdir, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { TOKEN_HISTORY_DAYS } from './periods.js';
import { TOKEN_FIELDS, type AdapterState, type UsageAdapter, type UsageObservation } from './types.js';
import { identity, object, tokenNumber } from './values.js';

/** 没有有效属主的锁文件在此时长内视为「正在创建」，超过后才当作残留清理 */
const STALE_LOCK_MS = 10_000;

interface Cursor {
  offset: number;
  identity: string;
  headLength: number;
  headHash: string;
  tailHash: string;
  state: AdapterState;
  issues: Record<string, number>;
}
interface Checkpoint {
  version: 1;
  observations: UsageObservation[];
  cursors: Record<string, Cursor>;
  syncedAt: string | null;
}
const RETAIN_MS = TOKEN_HISTORY_DAYS * 86_400_000;
const MAX_LINE = 32 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;

function validObservation(value: unknown): value is UsageObservation {
  const o = object(value), s = object(o.scope), t = object(o.tokens);
  return typeof o.observationId === 'string' && HASH.test(o.observationId)
    && typeof o.streamId === 'string' && HASH.test(o.streamId)
    && typeof o.observedAt === 'string' && Number.isFinite(Date.parse(o.observedAt))
    && ['requestKey', 'responseKey'].every((key) => o[key] === null || typeof o[key] === 'string' && HASH.test(o[key] as string))
    && typeof o.schemaVersion === 'string'
    && ['request', 'cumulative'].includes(String(o.basis))
    && typeof s.agentId === 'string' && typeof s.providerId === 'string'
    && ['accountRef', 'planRef', 'modelId', 'reasoningEffort', 'serviceTier', 'isolationKey']
      .every((key) => s[key] === null || typeof s[key] === 'string')
    && TOKEN_FIELDS.every((key) => t[key] === null || tokenNumber(t[key]) !== null)
    && (o.lastTokens === null || TOKEN_FIELDS.every((key) => object(o.lastTokens)[key] === null
      || tokenNumber(object(o.lastTokens)[key]) !== null))
    && Array.isArray(o.issues) && o.issues.every((code) => typeof code === 'string');
}

export class TokenLedger {
  readonly observations = new Map<string, UsageObservation>();
  private requestIndex = new Map<string, Set<string>>();
  private cursors: Record<string, Cursor> = {};
  private readonly ready: Promise<void>;
  private flight: Promise<void> | null = null;
  private blocked = false;
  warming = true;
  syncedAt: string | null = null;
  issues: Array<{ code: string; count: number }> = [];

  constructor(private directory: string, private adapters: UsageAdapter[], private now = Date.now,
    /** 恢复检查点时对每条观测做一次幂等迁移（如回填账户归属）；只补空缺，不覆写已确认值。 */
    private migrate?: (observation: UsageObservation) => UsageObservation) {
    this.ready = this.restore();
  }

  async loaded(): Promise<void> { await this.ready; }

  private async restore(): Promise<void> {
    try {
      const saved: unknown = JSON.parse(await readFile(join(this.directory, 'ledger.json'), 'utf8'));
      const data = object(saved);
      if (data.version !== 1 || !Array.isArray(data.observations) || !data.observations.every(validObservation)
        || !data.cursors || typeof data.cursors !== 'object'
        || !(data.syncedAt === null || typeof data.syncedAt === 'string' && Number.isFinite(Date.parse(data.syncedAt)))) throw new Error('invalid-checkpoint');
      for (const [key, value] of Object.entries(data.cursors)) {
        const cursor = object(value);
        const state = object(cursor.state), issues = object(cursor.issues);
        if (!HASH.test(key) || tokenNumber(cursor.offset) === null || tokenNumber(cursor.headLength) === null || Number(cursor.headLength) > 4096
          || typeof cursor.identity !== 'string' || typeof cursor.headHash !== 'string'
          || typeof cursor.tailHash !== 'string' || !HASH.test(cursor.headHash) || !HASH.test(cursor.tailHash)
          || !cursor.state || typeof cursor.state !== 'object' || Array.isArray(cursor.state)
          || !cursor.issues || typeof cursor.issues !== 'object' || Array.isArray(cursor.issues)
          || Object.values(state).some((value) => value !== null && typeof value !== 'string')
          || Object.values(issues).some((value) => tokenNumber(value) === null)) throw new Error('invalid-cursor');
      }
      this.cursors = data.cursors as Record<string, Cursor>;
      this.syncedAt = data.syncedAt as string | null;
      for (const o of data.observations) this.upsert(this.migrate ? this.migrate(o) : o);
    } catch (error) {
      if (object(error).code !== 'ENOENT') {
        this.blocked = true;
        this.warming = false;
        this.issues = [{ code: 'checkpoint-unreadable', count: 1 }];
      }
    }
  }

  /** 响应修订覆盖前值；无响应 ID 的早期记录由最终响应取代。 */
  private upsert(observation: UsageObservation): void {
    if (observation.basis === 'request' && observation.requestKey) {
      for (const id of this.requestIndex.get(observation.requestKey) ?? []) {
        const existing = this.observations.get(id);
        if (!existing) continue;
        if (observation.responseKey && !existing.responseKey) {
          this.observations.delete(id);
          this.requestIndex.get(observation.requestKey)?.delete(id);
        }
        if (!observation.responseKey && existing.responseKey) return;
      }
    }
    const previous = this.observations.get(observation.observationId);
    if (previous && previous.observedAt > observation.observedAt) return;
    if (previous && observation.basis === 'request') {
      // 流式快照可能沿用相同完成时间；复制旧文件不能把更完整的快照回退。
      if (previous.observedAt === observation.observedAt
        && (previous.tokens.totalTokens ?? -1) > (observation.tokens.totalTokens ?? -1)) return;
      // 更晚的无 usage 通知不能擦除已报告用量；修订保留已知明细。
      for (const key of TOKEN_FIELDS) observation.tokens[key] ??= previous.tokens[key];
    }
    this.observations.set(observation.observationId, observation);
    if (observation.requestKey) {
      const ids = this.requestIndex.get(observation.requestKey) ?? new Set<string>();
      ids.add(observation.observationId);
      this.requestIndex.set(observation.requestKey, ids);
    }
  }

  sync(options: { signal?: AbortSignal; budgetMs: number }): Promise<void> {
    if (!this.flight) this.flight = this.collect(options).finally(() => { this.flight = null; });
    return this.flight;
  }

  private async collect({ signal, budgetMs }: { signal?: AbortSignal; budgetMs: number }): Promise<void> {
    await this.ready;
    if (this.blocked) return;
    const release = await this.lock();
    if (!release) {
      this.issues = [{ code: 'checkpoint-writer-busy', count: 1 }];
      return;
    }
    try {
      // CLI 与 core 可以使用同一账本；拿到写锁后重新读取另一个进程的检查点。
      await this.restore();
      if (this.blocked) return;
      await this.collectLocked({ signal, budgetMs });
    } finally { await release(); }
  }

  private async lock(): Promise<(() => Promise<void>) | null> {
    const file = join(this.directory, 'writer.lock');
    const owner = JSON.stringify({ pid: process.pid, nonce: randomUUID() });
    try {
      await mkdir(this.directory, { recursive: true });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const handle = await open(file, 'wx');
          try { await handle.writeFile(owner); }
          finally { await handle.close(); }
          return async () => {
            try { if (await readFile(file, 'utf8') === owner) await unlink(file); } catch { /* 下轮明确报锁状态 */ }
          };
        } catch (error) {
          if (object(error).code !== 'EEXIST') return null;
          const existing = await readFile(file, 'utf8');
          let saved: Record<string, unknown> = {};
          try { saved = object(JSON.parse(existing)); } catch { /* 空文件或属主只写了一半 */ }
          if (Number.isSafeInteger(saved.pid) && Number(saved.pid) > 0) {
            try { process.kill(Number(saved.pid), 0); return null; }
            catch (cause) { if (object(cause).code !== 'ESRCH') return null; }
          } else if (this.now() - (await stat(file)).mtimeMs < STALE_LOCK_MS) {
            return null; // 刚创建、属主还没写完：下一轮再看，不误删其他进程的新锁
          }
          // 属主进程已退出，或锁文件一直没有有效属主（创建后进程即被终止）：清理后重试
          if (await readFile(file, 'utf8') === existing) await unlink(file);
        }
      }
    } catch { /* 错误不包含本地路径或日志正文 */ }
    return null;
  }

  private async collectLocked({ signal, budgetMs }: { signal?: AbortSignal; budgetMs: number }): Promise<void> {
    const deadline = performance.now() + Math.max(1, Math.min(30_000, budgetMs));
    const globalIssues = new Map<string, number>();
    const issue = (code: string) => globalIssues.set(code, (globalIssues.get(code) ?? 0) + 1);
    let more = false;
    try {
      for (const adapter of this.adapters) {
        const files: string[] = [];
        const walk = async (dir: string, depth: number): Promise<void> => {
          if (depth > 10) { issue('directory-depth-limit'); return; }
          try {
            for (const entry of await readdir(dir, { withFileTypes: true })) {
              if (entry.isDirectory()) await walk(join(dir, entry.name), depth + 1);
              else if (entry.isFile() && adapter.accepts(entry.name)) files.push(join(dir, entry.name));
            }
          } catch (error) {
            if (object(error).code !== 'ENOENT') issue(`${adapter.agentId}-source-unreadable`);
          }
        };
        for (const dir of adapter.directories) await walk(dir, 0);
        if (!files.length) issue(`${adapter.agentId}-no-log-files`);
        // 新近日期优先；已经读完的文件只核对游标，不重读正文。
        for (const file of files.sort().reverse()) {
          if (signal?.aborted || performance.now() >= deadline) { more = true; break; }
          try { if (await this.readSource(file, adapter, deadline, signal)) more = true; }
          catch { issue(`${adapter.agentId}-source-unreadable`); }
        }
      }
      this.warming = more;
      if (!more) this.syncedAt = new Date(this.now()).toISOString();
      for (const cursor of Object.values(this.cursors)) {
        for (const [code, count] of Object.entries(cursor.issues)) globalIssues.set(code, (globalIssues.get(code) ?? 0) + count);
      }
      this.issues = [...globalIssues].map(([code, count]) => ({ code, count }));
      this.prune();
      await this.save();
    } catch {
      // 保留可用的内存数字；磁盘失败与额度取数健康状态隔离。
      this.issues = [...this.issues, { code: 'checkpoint-write-failed', count: 1 }];
    }
  }

  private async readSource(file: string, adapter: UsageAdapter, deadline: number, signal?: AbortSignal): Promise<boolean> {
    const handle = await open(file, 'r');
    const key = identity(adapter.agentId, file);
    try {
      const stat = await handle.stat();
      const fileId = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
      let cursor = this.cursors[key];
      const hashAt = async (offset: number, length: number): Promise<string> => {
        const buf = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buf, 0, length, offset);
        return identity(buf.subarray(0, bytesRead).toString('base64'));
      };
      if (!cursor || cursor.identity !== fileId || cursor.offset > stat.size
        || cursor.headHash !== await hashAt(0, cursor.headLength)
        || cursor.tailHash !== await hashAt(Math.max(0, cursor.offset - 128), Math.min(128, cursor.offset))) {
        const headLength = Math.min(4096, stat.size);
        cursor = { offset: 0, identity: fileId, headLength, headHash: await hashAt(0, headLength),
          tailHash: await hashAt(0, 0), state: {}, issues: {} };
        this.cursors[key] = cursor;
      }
      delete cursor.issues['pending-line'];
      const issue = (code: string) => { cursor.issues[code] = (cursor.issues[code] ?? 0) + 1; };
      let position = cursor.offset;
      let pending: Buffer[] = [], length = 0, oversized = false;
      const buffer = Buffer.alloc(256 * 1024);
      while (position < stat.size) {
        if (signal?.aborted || (performance.now() >= deadline && length === 0)) break;
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, stat.size - position), position);
        if (!bytesRead) break;
        let start = 0;
        while (start < bytesRead) {
          const newline = buffer.indexOf(10, start);
          const end = newline >= 0 && newline < bytesRead ? newline : bytesRead;
          length += end - start;
          if (length > MAX_LINE) { oversized = true; pending = []; }
          if (!oversized) pending.push(Buffer.from(buffer.subarray(start, end)));
          if (end === bytesRead) break;
          if (oversized) issue('record-too-large');
          else {
            const line = Buffer.concat(pending).toString('utf8').trim();
            if (line) {
              try {
                const observation = adapter.parse(JSON.parse(line), cursor.state);
                if (observation) this.upsert(observation);
              } catch { issue('invalid-or-unidentified-record'); }
            }
          }
          cursor.offset = position + end + 1;
          pending = []; length = 0; oversized = false;
          start = end + 1;
          if (signal?.aborted || performance.now() >= deadline) {
            cursor.tailHash = await hashAt(Math.max(0, cursor.offset - 128), Math.min(128, cursor.offset));
            return cursor.offset < stat.size;
          }
        }
        position += bytesRead;
      }
      cursor.tailHash = await hashAt(Math.max(0, cursor.offset - 128), Math.min(128, cursor.offset));
      if (length > 0 && position >= stat.size) cursor.issues['pending-line'] = 1;
      return position < stat.size; // 半行等待下一次刷新，不让回填无限循环。
    } finally { await handle.close(); }
  }

  private prune(): void {
    const cutoff = this.now() - RETAIN_MS;
    const anchors = new Map<string, UsageObservation>();
    const last = new Map<string, UsageObservation>();
    const quarantined = new Set<string>();
    const ordered = [...this.observations.values()].sort((a, b) => a.observedAt.localeCompare(b.observedAt));
    for (const observation of ordered) {
      if (Date.parse(observation.observedAt) >= cutoff) continue;
      if (observation.basis === 'cumulative') {
        const prev = last.get(observation.streamId);
        if (observation.issues.includes('counter-quarantined') || (prev && TOKEN_FIELDS.some((key) =>
          observation.tokens[key] !== null && prev.tokens[key] !== null && observation.tokens[key]! < prev.tokens[key]!))) {
          quarantined.add(observation.streamId);
        }
        last.set(observation.streamId, observation);
        const old = anchors.get(observation.streamId);
        if (!old || observation.observedAt > old.observedAt) anchors.set(observation.streamId, observation);
      }
      this.observations.delete(observation.observationId);
      if (observation.requestKey) {
        const ids = this.requestIndex.get(observation.requestKey);
        ids?.delete(observation.observationId);
        if (ids?.size === 0) this.requestIndex.delete(observation.requestKey);
      }
    }
    for (const anchor of anchors.values()) {
      if (quarantined.has(anchor.streamId) && !anchor.issues.includes('counter-quarantined')) anchor.issues.push('counter-quarantined');
      this.observations.set(anchor.observationId, anchor);
    }
  }

  private async save(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const data: Checkpoint = { version: 1, observations: [...this.observations.values()],
      cursors: this.cursors, syncedAt: this.syncedAt };
    const temp = join(this.directory, 'ledger.json.tmp');
    const handle = await open(temp, 'w');
    try { await handle.writeFile(JSON.stringify(data)); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temp, join(this.directory, 'ledger.json'));
  }
}
