import { queryFetch } from '../providers/transport.js';
import type { WorkbuddyDailyReward } from './types.js';

export function hasWorkbuddyCredentials(): boolean {
  return !!(process.env.WORKBUDDY_COOKIE || process.env.WORKBUDDY_TOKEN);
}
async function readDailyReward(headers: Record<string, string>, signal: AbortSignal): Promise<WorkbuddyDailyReward | undefined> {
  try {
    const response = await queryFetch('https://www.workbuddy.cn/v2/billing/meter/checkin-activity-status', {
      method: 'POST', headers, body: '{}', redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
    });
    if (!response.ok) return undefined;
    const body = await response.json() as { code?: number; data?: { active?: boolean; today_checked_in?: boolean; daily_credit?: number } };
    const data = body?.data;
    if (body?.code !== 0 || data?.active !== true || typeof data.today_checked_in !== 'boolean'
      || typeof data.daily_credit !== 'number' || !Number.isFinite(data.daily_credit) || data.daily_credit <= 0) return undefined;
    return { amount: data.daily_credit, claimed: data.today_checked_in };
  } catch { return undefined; }
}

export async function readWorkbuddyDirect(signal: AbortSignal): Promise<{
  used: number; total: number; remaining: number; counter: string; reward?: WorkbuddyDailyReward;
}> {
  const headers: Record<string,string> = { 'Content-Type':'application/json' };
  if (process.env.WORKBUDDY_COOKIE) headers.Cookie=process.env.WORKBUDDY_COOKIE;
  if (process.env.WORKBUDDY_TOKEN) headers.Authorization=process.env.WORKBUDDY_TOKEN.startsWith('Bearer ')
    ? process.env.WORKBUDDY_TOKEN : `Bearer ${process.env.WORKBUDDY_TOKEN}`;
  const [res, reward] = await Promise.all([
    queryFetch('https://www.workbuddy.cn/billing/meter/get-user-resource-summary', { method:'POST',headers,body:'{}',signal }),
    readDailyReward(headers, signal),
  ]);
  // 带上 HTTP 状态：调用方据此区分「登录态失效」与「网络不可达」
  if (!res.ok) throw Object.assign(new Error(res.status === 401 || res.status === 403 ? '登录态已失效' : `查询失败 HTTP ${res.status}`), { status: res.status });
  const payload=await res.json() as { data?: { Packages?: Array<Record<string,unknown>>; TotalCredits?: unknown } };
  const packages=payload.data?.Packages;
  if (!Array.isArray(packages) || !packages.length) throw new Error('积分响应缺少套餐字段');
  const sum=(key:string) => packages.reduce((total,row) => {
    const raw=row[key]; const value=typeof raw === 'number' || typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
    if (!Number.isFinite(value) || value<0) throw new Error('积分响应字段无效');
    return total+value;
  },0);
  const used=sum('CycleUsedCapacity'), total=sum('CycleTotalCapacity');
  const remaining=Number(payload.data?.TotalCredits ?? sum('CycleRemainCapacity'));
  if (!Number.isFinite(remaining) || remaining<0) throw new Error('积分响应剩余值无效');
  const counter = JSON.stringify(packages.map((pkg) => JSON.stringify([pkg.PackageCode, Number(pkg.CycleTotalCapacity)])).sort());
  return {used,total,remaining,counter,reward};
}
