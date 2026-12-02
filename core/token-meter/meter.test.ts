import { createHash } from 'node:crypto';
import { appendFile, copyFile, mkdtemp, mkdir, readFile, writeFile, rm, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, describe, expect, it } from 'vitest';
import { createTokenMeter } from './index.js';
import { TokenLedger } from './ledger.js';
import { codexAdapter } from './adapters/codex.js';
import { zcodeAdapter } from './adapters/zcode.js';
import { periodRange } from './periods.js';
import type { TokenRange } from './types.js';

const NOW = Date.parse('2026-11-06T08:00:00Z');
const range: TokenRange = { from: '2026-11-05T00:00:00Z', to: '2026-11-07T00:00:00Z', timeZone: 'UTC' };
const usage = (total: number) => ({ input_tokens: total - 10, output_tokens: 10, total_tokens: total,
  cached_input_tokens: 0, cache_write_input_tokens: 0, reasoning_output_tokens: 5 });
const counter = (at: string, total: number, last?: Record<string, number>) => ({ type: 'event_msg', timestamp: at,
  payload: { type: 'token_count', info: { total_token_usage: usage(total), last_token_usage: last } } });
const zrow = (responseId: string | null, total: number | null = 5900, overrides = {}) => ({ type: 'model_io',
  sessionId: 'session', requestId: 'request', attempt: 1,
  model: { providerId: 'account:plan-a', modelId: 'model' }, completedAt: '2026-11-06T04:00:00Z',
  response: { responseId, usage: total === null ? {} : { inputTokens: total - 900, outputTokens: 900,
    cacheReadTokens: 1500, cacheWriteTokens: 0, totalTokens: total } }, ...overrides });
const lines = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
const roots: string[] = [];
afterAll(async () => { for (const root of roots) await rm(root, { recursive: true, force: true }); });
async function fixture(rows: unknown[], codex = false) {
  const root = await mkdtemp(join(tmpdir(), 'agentdash-tokens-'));
  roots.push(root);
  const source = join(root, 'source');
  const directory = join(root, 'meter');
  await mkdir(source);
  const file = join(source, codex ? 'rollout.jsonl' : 'model-io-a.jsonl');
  await writeFile(file, lines(rows));
  const adapters = [codex ? codexAdapter([source]) : zcodeAdapter([source])];
  const make = () => createTokenMeter({ directory, adapters, now: () => NOW });
  const meter = make();
  await meter.sync({ budgetMs: 30_000 });
  return { root, source, file, directory, make, meter };
}

describe('TokenMeter 请求账本', () => {
  it('近 90 天保留旧于 30 天的实际用量，缺日期保持 null', async () => {
    const f = await fixture([zrow('expired', 6900, { completedAt: '2026-08-08T04:00:00Z' }),
      zrow('early', 5900, { completedAt: '2026-08-10T04:00:00Z' }), zrow('recent')]);
    const scope = { agentId: 'zcode' };
    const history = await f.meter.query(scope, periodRange('last-90-days', NOW, 'UTC'));
    const weekly = await f.meter.query(scope, periodRange('last-7-days', NOW, 'UTC'));
    expect(history.summaries[0].daily).toHaveLength(90);
    expect(history.summaries[0].daily.slice(0, 2)).toEqual([
      { date: '2026-08-09', tokens: null, coverage: 'unknown' },
      { date: '2026-08-10', tokens: 5900, coverage: 'partial' },
    ]);
    expect(history.summaries[0].daily.slice(-7)).toEqual(weekly.summaries[0].daily);
    const saved = JSON.parse(await readFile(join(f.directory, 'ledger.json'), 'utf8'));
    expect(saved.observations.map((row: { observedAt: string }) => row.observedAt.slice(0, 10)).sort())
      .toEqual(['2026-08-10', '2026-11-06']);
  });

  it('缓存是输入子项；失败有 usage 仍计数；未知记录不填零；套餐分组', async () => {
    const f = await fixture([zrow('r1'), zrow('r1'),
      zrow('r2', 5900, { attempt: 2, error: { private: 'DO NOT PERSIST' } }),
      zrow(null, null, { requestId: 'failed' }),
      zrow('r3', 5900, { model: { providerId: 'account:plan-b', modelId: 'model' } })]);
    const report = await f.meter.query({}, range);
    expect(report.summaries).toHaveLength(2);
    expect(report.summaries[0]).toMatchObject({ reported: { totalTokens: 11800, inputTokens: 10000,
      cachedInputTokens: 3000, outputTokens: 1800, reasoningOutputTokens: null }, unknownUsageRecords: 1 });
    const saved = await readFile(join(f.directory, 'ledger.json'), 'utf8');
    expect(saved).not.toContain('DO NOT PERSIST');
    expect(saved).not.toContain('"requestId"');
  });

  it('复制、重放、重启、截断和同路径替换都不重复；修订覆盖已知请求', async () => {
    const f = await fixture([zrow('r1')]);
    await copyFile(f.file, join(f.source, 'model-io-copy.jsonl'));
    await appendFile(f.file, lines([zrow('r1', 6900, { completedAt: '2026-11-06T04:01:00Z' })]));
    await f.meter.sync({ budgetMs: 30_000 });
    expect((await f.meter.query({}, range)).summaries[0].reported.totalTokens).toBe(6900);
    const restarted = f.make();
    await restarted.sync({ budgetMs: 30_000 });
    expect((await restarted.query({}, range)).summaries[0].reported.totalTokens).toBe(6900);
    await writeFile(f.file, lines([zrow('r2', 5900, { requestId: 'request-2' })]));
    await restarted.sync({ budgetMs: 30_000 });
    expect((await restarted.query({}, range)).summaries[0].reported.totalTokens).toBe(12800);
  });

  it('UTF-8 半行游标仅提交完整行；无响应 ID 的早期通知被最终响应替代', async () => {
    const f = await fixture([zrow(null, null)]);
    const line = JSON.stringify({ ...zrow('r1'), privatePrompt: '中文测试，不落盘' });
    const bytes = Buffer.from(line + '\n');
    await appendFile(f.file, bytes.subarray(0, bytes.length - 3));
    await f.meter.sync({ budgetMs: 30_000 });
    expect((await f.meter.query({}, range)).summaries[0].unknownUsageRecords).toBe(1);
    await appendFile(f.file, bytes.subarray(bytes.length - 3));
    await f.meter.sync({ budgetMs: 30_000 });
    const report = await f.meter.query({}, range);
    expect(report.summaries[0]).toMatchObject({ records: 1, unknownUsageRecords: 0, reported: { totalTokens: 5900 } });
    expect(await readFile(join(f.directory, 'ledger.json'), 'utf8')).not.toContain('中文测试');
  });

  it('不同重试响应分别计数；无效数字及不一致总量明确报告', async () => {
    const f = await fixture([zrow('r1'), zrow('r2'), zrow('bad', null, { response: {
      responseId: 'bad', usage: { inputTokens: -1, outputTokens: 1, totalTokens: Number.MAX_SAFE_INTEGER + 1 },
    } })]);
    const summary = (await f.meter.query({}, range)).summaries[0];
    expect(summary.reported.totalTokens).toBe(11800);
    expect(summary.unknownUsageRecords).toBe(1);
    expect(summary.issues).toContainEqual({ code: 'invalid-token-count', count: 1 });
  });

  it('不一致总量只排除该条观测，保留同一主体其他有效用量', async () => {
    const f = await fixture([zrow('good'), zrow('bad', null, { response: { responseId: 'bad', usage: {
      inputTokens: 10, outputTokens: 20, totalTokens: 1000,
    } } })]);
    const summary = (await f.meter.query({}, range)).summaries[0];
    expect(summary.reported.totalTokens).toBe(5900);
    expect(summary.unknownUsageRecords).toBe(1);
    expect(summary.issues).toContainEqual({ code: 'excluded-token-record', count: 1 });
  });

  it('相同时间的流式修订与旧副本按完整度合并，不随读取顺序回退', async () => {
    const f = await fixture([zrow('r1', 6900), zrow('r1', 5900)]);
    expect((await f.meter.query({}, range)).summaries[0].reported.totalTokens).toBe(6900);
    await appendFile(f.file, lines([zrow('r1', 7900)]));
    await f.meter.sync({ budgetMs: 30_000 });
    expect((await f.meter.query({}, range)).summaries[0].reported.totalTokens).toBe(7900);
  });

  it('损坏检查点保留原文，不覆盖；错误不带原始行', async () => {
    const f = await fixture([zrow('r1')]);
    await writeFile(join(f.directory, 'ledger.json'), 'broken-checkpoint');
    const restarted = f.make();
    await restarted.sync({ budgetMs: 1000 });
    const report = await restarted.query({}, range);
    expect(report.issues).toContainEqual({ code: 'checkpoint-unreadable', count: 1 });
    expect(await readFile(join(f.directory, 'ledger.json'), 'utf8')).toBe('broken-checkpoint');
  });

  it('首次回填受预算控制；并发 sync 单飞，后续补齐', async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => zrow(`r${i}`, 5900, { requestId: `q${i}` }));
    const f = await fixture([]);
    await appendFile(f.file, lines(rows));
    await Promise.all([f.meter.sync({ budgetMs: 1 }), f.meter.sync({ budgetMs: 1 })]);
    expect((await f.meter.query({}, range)).coverage).toBe('warming');
    await f.meter.sync({ budgetMs: 30_000 });
    expect((await f.meter.query({}, range)).summaries[0].reported.totalTokens).toBe(2000 * 5900);
  });

  it('两个实例依次提交时重读检查点；中断后仅凭账本也可恢复', async () => {
    const f = await fixture([zrow('r1')]);
    const other = f.make();
    await other.query({}, range); // 先读旧检查点。
    await appendFile(f.file, lines([zrow('r2', 5900, { requestId: 'q2' })]));
    await f.meter.sync({ budgetMs: 30_000 });
    await other.sync({ budgetMs: 30_000 });
    expect((await other.query({}, range)).summaries[0].reported.totalTokens).toBe(11800);
    await rm(f.file);
    const restarted = f.make();
    await restarted.sync({ budgetMs: 30_000 });
    expect((await restarted.query({}, range)).summaries[0].reported.totalTokens).toBe(11800);
  });

  it('请求恰在边界只进入一个区间；确认零与空 usage 有区别', async () => {
    const f = await fixture([zrow('zero', 0, { response: { responseId: 'zero', usage: {
      inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    } }, completedAt: '2026-11-06T00:00:00Z' })]);
    expect((await f.meter.query({}, { ...range, to: '2026-11-06T00:00:00Z' })).summaries).toHaveLength(0);
    const today = (await f.meter.query({}, { ...range, from: '2026-11-06T00:00:00Z' })).summaries[0];
    expect(today.reported.totalTokens).toBe(0);
    expect(today.unknownUsageRecords).toBe(0);
  });
});

describe('Codex 累计差分', () => {
  const meta = { type: 'session_meta', payload: { id: 'one-session', model_provider: 'openai' } };
  it('100→160→160→210，仅计已知基线后 110，不把首条历史 100 填到今日', async () => {
    const f = await fixture([meta, counter('2026-11-05T23:00:00Z', 100),
      counter('2026-11-06T01:00:00Z', 160, { input_tokens: 60, output_tokens: 0, total_tokens: 60 }),
      counter('2026-11-06T01:01:00Z', 160, { input_tokens: 60, output_tokens: 0, total_tokens: 60 }),
      counter('2026-11-06T02:00:00Z', 210, { input_tokens: 50, output_tokens: 0, total_tokens: 50 })], true);
    const report = await f.meter.query({}, { ...range, from: '2026-11-06T00:00:00Z' });
    expect(report.summaries[0].reported.totalTokens).toBe(110);
    await copyFile(f.file, join(f.source, 'archived-copy.jsonl'));
    await f.meter.sync({ budgetMs: 30_000 });
    expect((await f.meter.query({}, { ...range, from: '2026-11-06T00:00:00Z' })).summaries[0].reported.totalTokens).toBe(110);
  });

  it('计数下降隔离；首条只计可定位 last；派生会话单列', async () => {
    const f = await fixture([{ ...meta, payload: { ...meta.payload, source: { subagent: {} } } },
      counter('2026-11-06T01:00:00Z', 100, usage(20)),
      counter('2026-11-06T02:00:00Z', 50, usage(30)),
      counter('2026-11-06T03:00:00Z', 120, usage(70))], true);
    const summary = (await f.meter.query({}, range)).summaries[0];
    expect(summary.reported.totalTokens).toBe(20);
    expect(summary.unknownUsageRecords).toBe(2);
    expect(summary.scope.isolationKey).not.toBeNull();
    expect(summary.issues.some((i) => i.code === 'counter-decreased-or-revised')).toBe(true);
  });

  it('跨日批量增量不伪造每日精度；部分相交范围不计为实测', async () => {
    const f = await fixture([meta, counter('2026-11-05T23:00:00Z', 100),
      counter('2026-11-06T01:00:00Z', 160)], true);
    const summary = (await f.meter.query({}, range)).summaries[0];
    expect(summary.reported.totalTokens).toBe(60);
    expect(summary.daily.every((d) => d.tokens === null)).toBe(true);
    const today = (await f.meter.query({}, { ...range, from: '2026-11-06T00:00:00Z' })).summaries[0];
    expect(today.reported.totalTokens).toBeNull();
    expect(today.unallocatedTokens).toBe(60);
  });

  it('迟到基线重放修正已有区间；同一模型不同日期半开分桶', async () => {
    const f = await fixture([meta, counter('2026-11-06T01:00:00Z', 160)], true);
    await writeFile(join(f.source, 'older.jsonl'), lines([meta, counter('2026-11-06T00:00:00Z', 100)]));
    await f.meter.sync({ budgetMs: 30_000 });
    expect((await f.meter.query({}, range)).summaries[0].reported.totalTokens).toBe(60);
    const prior = await f.meter.query({}, { ...range, to: '2026-11-06T00:00:00Z' });
    expect(prior.summaries).toHaveLength(0);
  });
});

describe('Token 周期', () => {
  it('自然周从当地周一开始；滚动五小时不使用 quota resetsAt', () => {
    expect(periodRange('calendar-week', NOW).from).toBe('2026-11-01T16:00:00.000Z');
    expect(periodRange('rolling-5h', NOW).from).toBe('2026-11-06T03:00:00.000Z');
    expect(periodRange('day', Date.parse('2026-03-08T20:00:00Z'), 'America/New_York').from).toBe('2026-03-08T05:00:00.000Z');
  });
  it('当天 00:00 因夏令时跳时而不存在的时区，也能得到当地日起点', () => {
    // 圣地亚哥 2026-09-06、哈瓦那 2026-03-08：00:00 直接跳到 01:00，旧实现在这类日期抛 unsupported-local-date
    const jump = periodRange('day', Date.parse('2026-09-06T15:00:00Z'), 'America/Santiago').from;
    expect(jump).toBe('2026-09-06T04:00:00.000Z'); // 当地 01:00（-03:00）
    expect(periodRange('day', Date.parse('2026-03-08T15:00:00Z'), 'America/Havana').from).toBe('2026-03-08T05:00:00.000Z');
    // 前后两天仍是正常的当地 00:00
    expect(periodRange('day', Date.parse('2026-09-05T15:00:00Z'), 'America/Santiago').from).toBe('2026-09-05T04:00:00.000Z');
    expect(periodRange('day', Date.parse('2026-09-07T15:00:00Z'), 'America/Santiago').from).toBe('2026-09-07T03:00:00.000Z');
  });
  it('无记录与确认零用量不同，查询拒绝无效范围/时区', async () => {
    const f = await fixture([]);
    expect((await f.meter.query({}, range)).coverage).toBe('unknown');
    await expect(f.meter.query({}, { ...range, from: range.to })).rejects.toThrow();
    await expect(f.meter.query({}, { ...range, timeZone: 'Not/AZone' })).rejects.toThrow();
  });
});

describe('用量归属确认', () => {
  it('accountRefs 命中时归到已确认账户，未命中保持未确认', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentdash-tokens-'));
    roots.push(root);
    const source = join(root, 'source'), directory = join(root, 'meter');
    await mkdir(source);
    await writeFile(join(source, 'model-io-a.jsonl'), lines([
      zrow('r1'), zrow('r2', 5900, { model: { providerId: 'account:plan-b', modelId: 'model' } }),
    ]));
    const meter = createTokenMeter({ directory, adapters: [
      zcodeAdapter([source], new Map([['plan-a', 'key-aaaaaaaaaaaaaaaaaaaaaaaa']]))], now: () => NOW });
    await meter.sync({ budgetMs: 30_000 });
    const summaries = (await meter.query({}, range)).summaries;
    expect(summaries).toHaveLength(2);
    const confirmed = summaries.find((s) => s.scope.planRef === 'plan-a');
    const unknown = summaries.find((s) => s.scope.planRef === 'plan-b');
    expect(confirmed?.scope.accountRef).toBe(
      createHash('sha256').update(JSON.stringify(['account', 'key-aaaaaaaaaaaaaaaaaaaaaaaa'])).digest('hex'));
    expect(unknown?.scope.accountRef).toBeNull();
  });
});

describe('账本写锁', () => {
  it('残留的空锁文件：10 秒内视为占用，超过后清理并继续回填', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentdash-tokens-'));
    roots.push(root);
    const source = join(root, 'source'), directory = join(root, 'meter');
    await mkdir(source);
    await writeFile(join(source, 'model-io-a.jsonl'), lines([zrow('r1')]));
    const make = () => new TokenLedger(directory, [zcodeAdapter([source])], () => NOW);
    await make().sync({ budgetMs: 30_000 }); // 先正常回填一次，建立目录与检查点
    const lock = join(directory, 'writer.lock');
    await writeFile(lock, ''); // 创建锁后进程即被终止，属主没写进去
    const other = make();
    await other.sync({ budgetMs: 30_000 });
    expect(other.issues).toContainEqual({ code: 'checkpoint-writer-busy', count: 1 });

    const stale = new Date(NOW - 60_000);
    await utimes(lock, stale, stale);
    await other.sync({ budgetMs: 30_000 });
    expect(other.issues.some((issue) => issue.code === 'checkpoint-writer-busy')).toBe(false);
    expect([...other.observations.values()]).toHaveLength(1);
  });
});
