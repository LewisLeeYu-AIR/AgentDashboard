import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createTokenMeter } from './index.js';
import { zcodeAdapter } from './adapters/zcode.js';
import type { TokenRange } from './types.js';

const NOW = Date.parse('2026-11-06T08:00:00Z');
const range: TokenRange = { from: '2026-11-05T00:00:00Z', to: '2026-11-07T00:00:00Z', timeZone: 'UTC' };
const zrow = (responseId: string, providerId = 'account:plan-a') => ({ type: 'model_io',
  sessionId: 'session', requestId: 'request', attempt: 1,
  model: { providerId, modelId: 'model' }, completedAt: '2026-11-06T04:00:00Z',
  response: { responseId, usage: { inputTokens: 5000, outputTokens: 900,
    cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 5900 } } });
const lines = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
const refOf = (key: string) => createHash('sha256').update(JSON.stringify(['account', key])).digest('hex');
const roots: string[] = [];
afterAll(async () => { for (const root of roots) await rmDir(root); });

async function rmDir(root: string) {
  const { rm } = await import('node:fs/promises');
  await rm(root, { recursive: true, force: true });
}

describe('用量归属确认', () => {
  it('账本恢复迁移只补空缺账户归属，不覆写已确认值', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentdash-tokens-'));
    roots.push(root);
    const source = join(root, 'source'), directory = join(root, 'meter');
    await mkdir(source);
    await writeFile(join(source, 'model-io-a.jsonl'), lines([zrow('r1')]));
    // 第一本账本无账户表：落盘的观测无归属。
    const first = createTokenMeter({ directory, adapters: [zcodeAdapter([source])], now: () => NOW });
    await first.sync({ budgetMs: 30_000 });
    // 第二本账本带账户表：恢复检查点时回填，并落盘固化。
    const second = createTokenMeter({ directory, adapters: [zcodeAdapter([source])],
      accountRefs: new Map([['plan-a', 'key-bbbbbbbbbbbbbbbbbbbbbbbb']]), now: () => NOW });
    await second.sync({ budgetMs: 30_000 });
    const stamped = (await second.query({}, range)).summaries.find((s) => s.scope.planRef === 'plan-a');
    expect(stamped?.scope.accountRef).toBe(refOf('key-bbbbbbbbbbbbbbbbbbbbbbbb'));
    // 再次换表加载：已确认的观测不覆写，新表对旧数据不生效。
    const third = createTokenMeter({ directory, adapters: [zcodeAdapter([source])],
      accountRefs: new Map([['plan-a', 'key-cccccccccccccccccccccccc']]) });
    const reloaded = (await third.query({}, range)).summaries.find((s) => s.scope.planRef === 'plan-a');
    expect(reloaded?.scope.accountRef).toBe(refOf('key-bbbbbbbbbbbbbbbbbbbbbbbb'));
  });

  it('账户表缺密钥时解析正常，观测保持未确认', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentdash-tokens-'));
    roots.push(root);
    const source = join(root, 'source'), directory = join(root, 'meter');
    await mkdir(source);
    await writeFile(join(source, 'model-io-a.jsonl'), lines([zrow('r1', 'account:plan-b')]));
    const meter = createTokenMeter({ directory, adapters: [zcodeAdapter([source])],
      accountRefs: new Map([['plan-a', 'key-bbbbbbbbbbbbbbbbbbbbbbbb']]), now: () => NOW });
    await meter.sync({ budgetMs: 30_000 });
    expect((await meter.query({}, range)).summaries.find((s) => s.scope.planRef === 'plan-b')
      ?.scope.accountRef).toBeNull();
  });
});
