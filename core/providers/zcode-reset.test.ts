import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createZcodeResetReader, parseZcodeResetStatus, readZcodeAccountRefs, readZcodeLogin,
  ZCODE_RESET_URL } from './zcode-reset.js';
import { createZcodeProvider } from './zcode.js';
import { isResetStatus } from '../guards.js';
import type { FetchLike } from './coding-plan.js';

const keyringStore = vi.hoisted(() => new Map<string, string>());
vi.mock('@napi-rs/keyring', () => ({
  Entry: class {
    user: string;
    constructor(_service: string, user: string) { this.user = user; }
    getPassword(): string | null { return keyringStore.get(this.user) ?? null; }
  },
}));

const NOW = Date.parse('2026-11-09T08:00:00Z');
const EXPIRES = NOW + 86_400_000;
const payload = (five: unknown[] = [], week: unknown[] = [{ expire_at: EXPIRES }, { expire_at: EXPIRES }]) => ({
  code: 0, data: { available_five_hour_resets: five, available_week_resets: week },
});
const login = { authorization: 'Bearer test-zcode', businessToken: 'test-business' };
const response = (body: unknown, status = 200) => ({ ok: status === 200, status, json: async () => body });
const dirs: string[] = [];
/** 仅测试夹具：非真实凭据，只为让配置解析器接受该形状。 */
const fixtureQuotaOption = 'fixture-only';
function fixture(credentials: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'agentdash-reset-')); dirs.push(dir);
  const configFile = join(dir, 'config.json'), credentialsFile = join(dir, 'credentials.json');
  writeFileSync(credentialsFile, JSON.stringify(credentials));
  writeFileSync(configFile, JSON.stringify({ provider: { 'builtin:bigmodel-coding-plan': {
    enabled: true, options: { apiKey: fixtureQuotaOption, baseURL: 'https://open.bigmodel.cn/api/anthropic' },
  } } }));
  return { configFile, credentialsFile };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('官方重置响应', () => {
  it('分别计数，保留同到期时间的多张卡，排除已过期卡', () => {
    const result = parseZcodeResetStatus(payload([{ expire_at: NOW }]), NOW);
    expect(result?.fiveHourExpiresAt).toEqual([]);
    expect(result?.weeklyExpiresAt).toHaveLength(2);
    expect(isResetStatus(result)).toBe(true);
  });
  it('明确空数组是零，缺字段、错误信封、非法日期均是未知', () => {
    expect(parseZcodeResetStatus(payload([], []), NOW)?.weeklyExpiresAt).toEqual([]);
    for (const v of [{}, { code: 0, data: {} }, { ...payload(), code: 200 }, { ...payload(), success: false },
      payload([], [{ expire_at: '1799000000000' }]), payload([], [{ expire_at: Infinity }]), payload([], [{ expire_at: 1e20 }])]) {
      expect(parseZcodeResetStatus(v, NOW)).toBeNull();
    }
    expect(isResetStatus({ health: 'ok', fetchedAt: new Date(NOW).toISOString(), fiveHourExpiresAt: null, weeklyExpiresAt: null })).toBe(false);
  });
});

describe('本机只读登录态', () => {
  it('兼容明文和官方 enc:v1 格式；供应商不符、损坏和未来格式拒绝读取', () => {
    const secret = 'test-only-cipher-secret'; vi.stubEnv('ZCODE_CREDENTIAL_SECRET', secret);
    const encode = (value: string) => {
      const iv = randomBytes(12), key = createHash('sha256').update(secret).digest();
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return `enc:v1:${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
    };
    const creds = { 'oauth:active_provider': encode('bigmodel'), zcodejwttoken: encode('test-zcode'), 'oauth:bigmodel:access_token': encode('test-business') };
    const paths = fixture(creds);
    expect(readZcodeLogin(paths.credentialsFile, 'bigmodel')).toEqual(login);
    expect(readZcodeLogin(paths.credentialsFile, 'zai')).toBeNull();
    writeFileSync(paths.credentialsFile, JSON.stringify({ ...creds, zcodejwttoken: 'enc:v2:bad' }));
    expect(readZcodeLogin(paths.credentialsFile, 'bigmodel')).toBeNull();
    writeFileSync(paths.credentialsFile, JSON.stringify({ ...creds, zcodejwttoken: 'enc:v1:bad.bad.bad' }));
    expect(readZcodeLogin(paths.credentialsFile, 'bigmodel')).toBeNull();
    expect(readZcodeLogin('missing', 'bigmodel')).toBeNull();
  });
});

describe('本机只读登录态（enc:v2:os 系统钥匙串）', () => {
  const V2_KEY = randomBytes(32);
  const sealV2 = (value: string, key: Buffer = V2_KEY) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `enc:v2:os:${createHash('sha256').update(key).digest('hex').slice(0, 24)}:${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
  };
  const keyringUserOf = (file: string) => createHash('sha256').update(resolve(file)).digest('hex');

  it('钥匙串密钥可用时解密登录态与账户槽位', () => {
    const paths = fixture({
      'oauth:active_provider': sealV2('bigmodel'), zcodejwttoken: sealV2('test-zcode'),
      'oauth:bigmodel:access_token': sealV2('test-business'),
      'account-provider:account:bigmodel-individual-coding-plan:identity': sealV2('key-test-1234567890123456789012'),
    });
    keyringStore.set(keyringUserOf(paths.credentialsFile), V2_KEY.toString('base64url'));
    expect(readZcodeLogin(paths.credentialsFile, 'bigmodel')).toEqual(login);
    expect(readZcodeAccountRefs(paths.credentialsFile).get('bigmodel-individual-coding-plan'))
      .toBe('key-test-1234567890123456789012');
    // 另一供应商家族不混配
    expect(readZcodeLogin(paths.credentialsFile, 'zai')).toBeNull();
  });

  it('keyId 不匹配与钥匙串缺密钥一律拒绝，不部分读取', () => {
    const creds = {
      'oauth:active_provider': sealV2('bigmodel', randomBytes(32)),
      zcodejwttoken: sealV2('test-zcode'), 'oauth:bigmodel:access_token': sealV2('test-business'),
    };
    const paths = fixture(creds);
    keyringStore.set(keyringUserOf(paths.credentialsFile), V2_KEY.toString('base64url'));
    expect(readZcodeLogin(paths.credentialsFile, 'bigmodel')).toBeNull();
    expect(readZcodeAccountRefs(paths.credentialsFile)).toEqual(new Map());

    const unseeded = fixture({
      'oauth:active_provider': sealV2('bigmodel'), zcodejwttoken: sealV2('test-zcode'),
      'oauth:bigmodel:access_token': sealV2('test-business'),
    });
    expect(readZcodeLogin(unseeded.credentialsFile, 'bigmodel')).toBeNull();
    expect(readZcodeAccountRefs(unseeded.credentialsFile)).toEqual(new Map());
    expect(readZcodeAccountRefs(join(tmpdir(), 'agentdash-missing-credentials.json'))).toEqual(new Map());
  });
});

describe('安全与查询调度', () => {
  it('只读固定接口、双鉴权、不重定向；60s 内单飞复用且不改写查询时间', async () => {
    let clock = NOW;
    const fetcher = vi.fn<FetchLike>(async () => response(payload()));
    const read = createZcodeResetReader(fetcher, () => clock);
    const results = await Promise.all([read(login), read(login), read(login)]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]).toMatchObject([ZCODE_RESET_URL, { method: 'GET', redirect: 'error', headers: {
      Authorization: login.authorization, 'X-Bigmodel-Authorization': login.businessToken, 'Bigmodel-Target-Type': 'PERSONAL',
    } }]);
    clock += 59_999;
    expect((await read(login)).fetchedAt).toBe(results[0].fetchedAt);
    expect(fetcher).toHaveBeenCalledTimes(1);
    clock += 1; await read(login); expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(results)).not.toContain('test-business');
  });
  it('失败退避与账户切换隔离；旧查询迟到不能污染新账户', async () => {
    let clock = NOW;
    const fetcher = vi.fn<FetchLike>(async () => response({}, 429));
    const read = createZcodeResetReader(fetcher, () => clock);
    expect((await read(login)).weeklyExpiresAt).toBeNull();
    clock += 60_000; await read(login); expect(fetcher).toHaveBeenCalledTimes(2);
    clock += 60_000; await read(login); expect(fetcher).toHaveBeenCalledTimes(2);
    clock += 60_000; await read(login); expect(fetcher).toHaveBeenCalledTimes(3);
    await read({ ...login, businessToken: 'new-account' }); expect(fetcher).toHaveBeenCalledTimes(4);
    await read(null);
    await read(login); expect(fetcher).toHaveBeenCalledTimes(5);

    let finish!: (v: ReturnType<typeof response>) => void;
    const delayed = vi.fn<FetchLike>().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockImplementation(async () => response(payload([], [])));
    const isolated = createZcodeResetReader(delayed, () => clock);
    const old = isolated(login);
    await isolated({ ...login, businessToken: 'new-account' });
    finish(response(payload())); await old;
    expect((await isolated({ ...login, businessToken: 'new-account' })).weeklyExpiresAt).toEqual([]);
  });
  it('4 秒超时返回未知，即使底层不响应 signal；错误内容不泄漏凭据', async () => {
    vi.useFakeTimers();
    const read = createZcodeResetReader(async () => new Promise(() => {}), () => NOW);
    const pending = read(login);
    await vi.advanceTimersByTimeAsync(4000);
    expect((await pending).health).toBe('unreachable');
    const failing = createZcodeResetReader(async () => { throw new Error(login.authorization); }, () => NOW);
    expect(JSON.stringify(await failing(login))).not.toContain(login.authorization);
    const controller = new AbortController(); controller.abort();
    expect((await createZcodeResetReader(async () => response(payload()), () => NOW)(login, controller.signal)).health).toBe('unreachable');
  });
  it('额度与重置同账户，任一路失败不丢失另一路已确认数据', async () => {
    const paths = fixture({ 'oauth:active_provider': 'bigmodel', zcodejwttoken: 'test-zcode', 'oauth:bigmodel:access_token': 'test-business' });
    const quota = { code: 200, data: { limits: [{ type: 'CREDIT_LIMIT', unit: 3, percentage: 30 }] } };
    const fetcher = vi.fn<FetchLike>(async (url) => response(url === ZCODE_RESET_URL ? payload() : quota));
    const snapshot = await createZcodeProvider(paths, () => NOW, fetcher).read();
    expect(snapshot.health).toBe('ok'); expect(snapshot.resetStatus?.weeklyExpiresAt).toHaveLength(2);
    expect(fetcher.mock.calls.find(([url]) => url !== ZCODE_RESET_URL)?.[1]?.headers?.Authorization).toBe(login.businessToken);
    const resetFailure: FetchLike = async (url) => response(url === ZCODE_RESET_URL ? {} : quota, url === ZCODE_RESET_URL ? 401 : 200);
    const partial = await createZcodeProvider(paths, () => NOW, resetFailure).read();
    expect(partial.health).toBe('ok'); expect(partial.resetStatus?.health).toBe('auth-required'); expect(partial.degraded).toContain('401');
    const quotaFailure: FetchLike = async (url) => response(payload(), url === ZCODE_RESET_URL ? 200 : 500);
    expect((await createZcodeProvider(paths, () => NOW, quotaFailure).read()).resetStatus?.weeklyExpiresAt).toHaveLength(2);
  });
});
