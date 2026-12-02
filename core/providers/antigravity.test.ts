import { describe, expect, it, vi } from 'vitest';
import { createAntigravityProvider, hasInteractiveAuthPrompt, readAntigravityQuota } from './antigravity.js';
import { aggregate } from '../aggregate.js';
import { isSnapshotSet } from '../guards.js';

const signal = new AbortController().signal;
const reset = '2026-12-01T05:00:00Z';
const period = (window: string, fraction?: unknown, resetTime?: unknown) =>
  ({ window, remaining_fraction: fraction, reset_time: resetTime });
const group = (name: string, ...buckets: unknown[]) => ({ name, buckets });
const usage = (...groups: unknown[]) => ({
  status: 'SUCCESS', num_turns: 0, command: { name: 'usage', data: { groups } },
});
const runWith = (payload: unknown, version = '1.5.18') =>
  vi.fn(async (_file: string, args: string[]) => args[0] === '--version' ? version : JSON.stringify(payload));

describe('Antigravity native quota query', () => {
  it('publishes one card and replaces previous account readings on reset-only or signed-out responses', async () => {
    const responses = [
      usage(group('Gemini', period('5h', 0), period('weekly', 0.7)), group('Claude', period('weekly', 0.5))),
      usage(group('Claude', period('5h', undefined, reset))),
      { status: 'ERROR', error: 'Authentication required' },
    ];
    const provider = createAntigravityProvider(s => readAntigravityQuota(s, 'agy', runWith(responses.shift())));
    const first = await aggregate({ providers: [provider] });
    expect(isSnapshotSet(first)).toBe(true);
    expect(first.agents).toHaveLength(1);
    expect(first.agents[0]).toMatchObject({ id: 'antigravity', providerName: 'Google', health: 'ok',
      primary: { ratio: 0 }, secondary: { ratio: 0.7 }, quotaGroups: [{ name: 'Gemini' }, { name: 'Claude' }] });
    const carry = new Map([[provider.id, first.agents[0]]]);
    const partial = await aggregate({ providers: [provider], carry });
    expect(partial.agents[0]).toMatchObject({ health: 'no-data', hasReading: false,
      quotaGroups: [{ name: 'Claude', fiveHour: { remainingFraction: null, resetsAt: new Date(reset).toISOString() } }] });
    const signedOut = await aggregate({ providers: [provider], carry });
    expect(signedOut.agents[0]).toMatchObject({ health: 'auth-required', hasReading: false });
    expect(signedOut.agents[0].quotaGroups).toBeUndefined();
  });
  it('reads both windows for each group and distinguishes zero from an absent fraction', async () => {
    const run = runWith(usage(
      group('Gemini Models', period('weekly', 0, reset), period('5h', 0.725, reset)),
      group('Claude and GPT models', period('5h', undefined, reset), period('weekly', 1)),
    ));
    expect(await readAntigravityQuota(signal, 'agy', run)).toEqual({ health: 'ok', groups: [
      { name: 'Gemini Models', fiveHour: { remainingFraction: 0.725, resetsAt: '2026-12-01T05:00:00.000Z' },
        weekly: { remainingFraction: 0, resetsAt: '2026-12-01T05:00:00.000Z' } },
      { name: 'Claude and GPT models', fiveHour: { remainingFraction: null, resetsAt: '2026-12-01T05:00:00.000Z' },
        weekly: { remainingFraction: 1, resetsAt: null } },
    ] });
    expect(run.mock.calls[1][1]).toEqual(expect.arrayContaining(['--disable-slash-commands=false', '-p', '/usage', '--output-format', 'json']));
  });

  it('accepts weekly-only accounts, drops unknown windows and omits private payload fields', async () => {
    const payload = usage(
      group('Gemini', period('weekly', 0.6, 'invalid'), period('monthly', 0.9)),
      group('someone@example.invalid', period('5h', 0.9)),
    );
    const result = await readAntigravityQuota(signal, 'agy', runWith({
      ...payload, response: 'private-prompt', account: 'private-account',
    }));
    expect(result).toEqual({ health: 'ok', groups: [
      { name: 'Gemini', fiveHour: null, weekly: { remainingFraction: 0.6, resetsAt: null } },
    ] });
  });

  it.each([null, undefined, '', '0', -0.1, 1.01])('treats invalid fraction %s as missing', async (fraction) => {
    const run = runWith(usage(group('Gemini', period('5h', fraction, reset))));
    expect(await readAntigravityQuota(signal, 'agy', run)).toMatchObject({ health: 'no-data' });
  });

  it.each(['1.1.10', '0.99.0', 'unknown'])('does not send a prompt to unsupported version %s', async version => {
    const run = runWith({}, version);
    expect(await readAntigravityQuota(signal, 'agy', run)).toMatchObject({ health: 'no-data' });
    expect(run.mock.calls.map(([, args]) => args)).toEqual([['--version']]);
  });

  it('requires a successful CLI command envelope and never interprets conversational output', async () => {
    const valid = usage(group('Gemini', period('5h', 0)));
    for (const payload of [{ response: '100%' }, { ...valid, num_turns: 1 }, { ...valid, command: { ...valid.command, name: 'model' } }]) {
      expect(await readAntigravityQuota(signal, 'agy', runWith(payload))).toMatchObject({ health: 'no-data' });
    }
    expect(await readAntigravityQuota(signal, 'agy', runWith(valid, '1.1.11'))).toMatchObject({ health: 'ok' });
  });

  it('classifies authentication, missing installations and transport failures without raw CLI diagnostics', async () => {
    const login = runWith({ status: 'ERROR', error: 'Authentication required. private-account' });
    expect(await readAntigravityQuota(signal, 'agy', login)).toEqual({
      health: 'auth-required', reason: '请使用当前 Google 账号登录 Antigravity CLI',
    });
    expect(await readAntigravityQuota(signal, null)).toMatchObject({ health: 'no-data' });
    const failure = await readAntigravityQuota(signal, 'agy', async () => { throw new Error('private-account'); });
    expect(failure.health).toBe('unreachable');
    expect(JSON.stringify(failure)).not.toContain('private-account');
  });

  it('ignores glog silent-auth lines and uses NUL as log-file on Windows', async () => {
    const glogStderr = [
      'W1202 13:00:18.881672      33 cache.go:269] Cache(userInfo): Singleflight refresh failed: error getting token source: You are not logged into Antigravity.',
      'I1202 13:00:18.989038       1 printmode.go:410] Print mode: not authenticated, trying silent auth',
      'I1202 13:00:21.136364       1 printmode.go:412] Print mode: silent auth succeeded',
    ].join('\n');
    expect(hasInteractiveAuthPrompt(glogStderr)).toBe(false);
    expect(hasInteractiveAuthPrompt(`${glogStderr}\nWaiting for authentication...`)).toBe(true);
    expect(hasInteractiveAuthPrompt('Please sign in to continue')).toBe(true);

    const run = runWith(usage(group('Gemini', period('5h', 0.8))));
    await readAntigravityQuota(signal, 'agy', run);
    const args = run.mock.calls[1][1];
    const logFlagIndex = args.indexOf('--log-file');
    expect(logFlagIndex).toBeGreaterThanOrEqual(0);
    if (process.platform === 'win32') {
      expect(args[logFlagIndex + 1]).toBe('NUL');
    }
  });
});
