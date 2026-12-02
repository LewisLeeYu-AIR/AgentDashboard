// 协议依据：zai-org/ZCode a9fe401e，bigmodelUsageQuotaProvider.ts / credentialCipherProvider.ts。
// 只读现有凭据，只调用 GET /status；不领取、不核销、不标记已读。
// enc:v2:os：密钥存系统钥匙串（服务名 "ZCode Credential Encryption"，
// 用户名为凭据文件绝对路径的 sha256 hex），keyId = sha256(key) 前 24 hex。
import { createDecipheriv, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir, platform, userInfo } from 'node:os';
import { resolve } from 'node:path';
import { Entry } from '@napi-rs/keyring';
import type { ResetStatus } from '../types.js';
import type { FetchLike } from './coding-plan.js';

export const ZCODE_RESET_URL = 'https://zcode.z.ai/api/v1/coding-plan/reset/status';
export interface ZcodeLogin { authorization: string; businessToken: string }
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const SYSTEM_KEY_SERVICE = 'ZCode Credential Encryption';
const systemKeys = new Map<string, Buffer>();
/** 与官方一致：从系统钥匙串读取该凭据文件的加密密钥（32 字节）。 */
function systemCredentialKey(file: string): Buffer {
  const path = resolve(file);
  let key = systemKeys.get(path);
  if (!key) {
    const password = new Entry(SYSTEM_KEY_SERVICE, createHash('sha256').update(path).digest('hex')).getPassword();
    key = Buffer.from(password ?? '', 'base64url');
    if (key.length !== 32) throw new Error('invalid system key');
    systemKeys.set(path, key);
  }
  return key;
}

/** 官方 enc:v2:os 信封：keyId 校验 + AES-256-GCM。 */
function openV2(value: string, key: Buffer): string {
  const rest = value.slice('enc:v2:os:'.length);
  const colon = rest.indexOf(':');
  if (colon !== 24 || rest.slice(0, colon) !== createHash('sha256').update(key).digest('hex').slice(0, 24)) {
    throw new Error('invalid credential format');
  }
  const [iv, tag, ciphertext] = rest.slice(colon + 1).split('.').map((p) => Buffer.from(p, 'base64url'));
  if (iv.length !== 12 || tag.length !== 16) throw new Error('invalid credential format');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8').trim();
}

/** 按值自动选择明文 / enc:v1 / enc:v2:os；其余格式一律抛错拒绝读取。 */
function openCredential(value: string, file: string): string {
  if (!value.startsWith('enc:')) return value.trim();
  if (value.startsWith('enc:v2:os:')) return openV2(value, systemCredentialKey(file));
  if (!value.startsWith('enc:v1:')) throw new Error('unsupported credential format');
  const parts = value.slice(7).split('.');
  if (parts.length !== 3) throw new Error('invalid credential format');
  const [iv, tag, ciphertext] = parts.map((p) => Buffer.from(p, 'base64url'));
  if (iv.length !== 12 || tag.length !== 16) throw new Error('invalid credential format');
  const secret = process.env['ZCODE_CREDENTIAL_SECRET']
    || `zcode-credential-fallback:${platform()}:${homedir()}:${userInfo().username}`;
  const key = createHash('sha256').update(secret).digest();
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8').trim();
}

export function readZcodeLogin(file: string, family: 'bigmodel' | 'zai'): ZcodeLogin | null {
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isRec(data)) return null;
    const read = (name: string): string => {
      const value = data[name];
      return typeof value === 'string' ? openCredential(value, file) : '';
    };
    // 不把另一供应商的登录态与当前额度混配。
    if (read('oauth:active_provider') !== family) return null;
    const jwt = read('zcodejwttoken');
    const businessToken = read(`oauth:${family}:access_token`);
    if (!jwt || !businessToken || /[\r\n]/.test(jwt + businessToken)) return null;
    return { authorization: /^Bearer\s/i.test(jwt) ? jwt : `Bearer ${jwt}`, businessToken };
  } catch {
    return null;
  }
}

/** 用量归属确认：解密各账户槽位（account-provider:account:<plan>:identity）的稳定 key id。
// 钥匙串或文件不可用时返回空表，用量面板账户列回退"账户未确认"。 */
export function readZcodeAccountRefs(file: string): Map<string, string> {
  const refs = new Map<string, string>();
  const prefix = 'account-provider:account:';
  const suffix = ':identity';
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isRec(data)) return refs;
    for (const [name, value] of Object.entries(data)) {
      if (!name.startsWith(prefix) || !name.endsWith(suffix)) continue;
      const plan = name.slice(prefix.length, name.length - suffix.length);
      if (typeof value !== 'string' || !value.startsWith('enc:')) continue;
      const plain = openCredential(value, file);
      if (plain && !plain.includes('\n') && !plain.includes('\r')) refs.set(plan, plain);
    }
  } catch {
    // 钥匙串或文件不可读时保持空表，不阻塞用量统计。
  }
  return refs;
}

export function parseZcodeResetStatus(payload: unknown, now: number): ResetStatus | null {
  if (!isRec(payload) || payload['code'] !== 0 || payload['success'] === false || !isRec(payload['data'])) return null;
  const dates = (value: unknown): string[] | null => {
    if (!Array.isArray(value)) return null;
    const result: string[] = [];
    for (const item of value) {
      if (!isRec(item) || typeof item['expire_at'] !== 'number'
        || !Number.isFinite(item['expire_at']) || item['expire_at'] <= 0
        || item['expire_at'] > 8.64e15) return null;
      // 官方契约为 Unix 毫秒。重复到期时间代表多张卡，不去重。
      if (item['expire_at'] > now) result.push(new Date(item['expire_at']).toISOString());
    }
    return result.sort();
  };
  const fiveHourExpiresAt = dates(payload['data']['available_five_hour_resets']);
  const weeklyExpiresAt = dates(payload['data']['available_week_resets']);
  return fiveHourExpiresAt === null || weeklyExpiresAt === null ? null
    : { health: 'ok', fiveHourExpiresAt, weeklyExpiresAt, fetchedAt: new Date(now).toISOString() };
}

export function unknownResetStatus(now: number, health: ResetStatus['health'], note: string): ResetStatus {
  return { health, fiveHourExpiresAt: null, weeklyExpiresAt: null, fetchedAt: new Date(now).toISOString(), note };
}

/** 独立 60s 缓存 + 单飞 + 1/2/5/15min 退避；账号切换立即隔离。 */
export function createZcodeResetReader(fetchImpl: FetchLike, now: () => number) {
  let state: { identity: string; value?: ResetStatus; nextAt: number; failures: number; pending?: Promise<ResetStatus> } | undefined;
  return async (login: ZcodeLogin | null, signal?: AbortSignal): Promise<ResetStatus> => {
    if (!login) {
      state = undefined;
      return unknownResetStatus(now(), 'auth-required', '重置次数需在 Zcode 登录对应 Coding Plan 账户');
    }
    const identity = createHash('sha256').update(JSON.stringify(login)).digest('hex');
    if (state?.identity !== identity) state = { identity, nextAt: 0, failures: 0 };
    const current = state;
    if (current.pending) return current.pending;
    if (current.value && now() < current.nextAt) return current.value;
    const query = async (): Promise<ResetStatus> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const controller = new AbortController();
      const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      let rejectAbort: (() => void) | undefined;
      let result: ResetStatus;
      try {
        const aborted = new Promise<never>((_, reject) => {
          rejectAbort = () => reject(new Error('aborted'));
          combined.addEventListener('abort', rejectAbort, { once: true });
          timer = setTimeout(() => controller.abort(), 4000);
        });
        const request = async () => {
          combined.throwIfAborted();
          const res = await fetchImpl(ZCODE_RESET_URL, {
            method: 'GET', redirect: 'error', signal: combined,
            headers: { Authorization: login.authorization, 'X-Bigmodel-Authorization': login.businessToken,
              'Bigmodel-Target-Type': 'PERSONAL', Accept: 'application/json' },
          });
          if (!res.ok) return unknownResetStatus(now(), res.status === 401 || res.status === 403 ? 'auth-required' : 'unreachable',
            `重置次数查询返回 HTTP ${res.status}`);
          const payload: unknown = await res.json();
          const parsed = parseZcodeResetStatus(payload, now());
          return parsed ?? unknownResetStatus(now(), 'no-data', '重置次数响应无效或登录态已失效，请在 Zcode 核查登录');
        };
        result = await Promise.race([request(), aborted]);
      } catch {
        result = unknownResetStatus(now(), 'unreachable', '重置次数查询超时或网络不可达');
      } finally {
        clearTimeout(timer);
        if (rejectAbort) combined.removeEventListener('abort', rejectAbort);
      }
      current.failures = result.health === 'ok' ? 0 : current.failures + 1;
      current.nextAt = now() + (result.health === 'ok' ? 60_000 : [60_000, 120_000, 300_000, 900_000][Math.min(current.failures - 1, 3)]);
      current.value = result;
      return result;
    };
    current.pending = query().finally(() => { current.pending = undefined; });
    return current.pending;
  };
}
