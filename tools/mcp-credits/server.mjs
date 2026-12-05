#!/usr/bin/env node
//
// 凭据只从本机环境变量读取，不落盘、不进日志、不回显：
//   WORKBUDDY_COOKIE  WorkBuddy 网页登录态（整条 Cookie）
//   WORKBUDDY_TOKEN   可选；若服务端认 Bearer 而非 Cookie 时使用
//
// 协议：MCP stdio，行分隔 JSON-RPC，只实现 initialize / tools/list / tools/call。
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = { name: 'agent-dashboard-credits', version: '0.1.1' };

const WORKBUDDY_URL = (path) => `${(process.env.WORKBUDDY_BASE ?? 'https://www.workbuddy.cn').replace(/\/+$/, '')}${path}`;

function num(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * WorkBuddy：data.Packages[] 每项 { PackageCode, CycleTotalCapacity, CycleUsedCapacity, CycleRemainCapacity }。
 * 账户会同时持有多个积分包，总量与已用需跨包求和；剩余以 data.TotalCredits 为准，
 * 缺失时才回退到逐包剩余之和。CycleXXX 字段按套餐周期结算，但接口不返回周期起点。
 */
export function normalizeWorkbuddy(payload, now = Date.now()) {
  const data = payload && typeof payload === 'object' ? payload.data ?? payload : null;
  if (!data || typeof data !== 'object') return null;
  const packages = Array.isArray(data.Packages) ? data.Packages : [];
  const rows = packages.map((p) => ({
    code: typeof p?.PackageCode === 'string' ? p.PackageCode : '',
    total: num(p?.CycleTotalCapacity),
    used: num(p?.CycleUsedCapacity),
    remain: num(p?.CycleRemainCapacity),
  })).filter((p) => p.total !== null || p.used !== null);
  if (rows.length === 0) return null;
  const sumOf = (key) => {
    const values = rows.map((r) => r[key]).filter((v) => v !== null);
    return values.length ? values.reduce((a, b) => a + b, 0) : null;
  };
  const current = [...rows].sort((a, b) => (b.total ?? 0) - (a.total ?? 0))[0];
  const total = sumOf('total');
  let used = sumOf('used');
  const remainSum = sumOf('remain');
  const remaining = num(data.TotalCredits) ?? remainSum;
  const hasReportedUsage = rows.length === packages.length && rows.every((row) => row.used !== null && row.used >= 0);
  if (used === null && total !== null && remaining !== null) used = Math.max(0, total - remaining);
  used ??= 0;
  return {
    agent: 'workbuddy',
    name: 'WorkBuddy',
    used,
    ...(hasReportedUsage
      ? { creditCounter: JSON.stringify(rows.map(({ code, total }) => JSON.stringify([code, total])).sort()) }
      : { inferredUsed: true }),
    total,
    remaining,
    percentage: total !== null && total > 0 ? Math.round((used / total) * 100) : null,
    unit: 'credits',
    plan: typeof data.SubscriptionPackageName === 'string' && data.SubscriptionPackageName
      ? data.SubscriptionPackageName
      : (typeof data.SubscriptionPackageCode === 'string' ? data.SubscriptionPackageCode : null),
    packageCode: current.code || null,
    packageCount: rows.length,
    // 只标周期名，不伪造起点，dashboard 仍按本地周期阈值扣基线
    cycle: 'package',
  };
}

class FetchFailure extends Error {
  constructor(status) {
    super(status === 401 || status === 403 ? `登录态无效（HTTP ${status}）` : `接口返回 HTTP ${status}`);
    this.status = status;
  }
}

async function requestJson(url, init, timeoutMs = 5000) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  if (!res.ok) throw new FetchFailure(res.status);
  return res.json();
}

const workbuddyHeaders = () => {
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  const cookie = (process.env.WORKBUDDY_COOKIE ?? '').trim();
  if (cookie) headers.Cookie = cookie;
  const token = (process.env.WORKBUDDY_TOKEN ?? '').trim();
  if (token) headers.Authorization = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
  return headers.Cookie || headers.Authorization ? headers : null;
};

export async function fetchWorkbuddy() {
  const headers = workbuddyHeaders();
  if (!headers) throw new Error('缺少环境变量 WORKBUDDY_COOKIE 或 WORKBUDDY_TOKEN');
  const init = { method: 'POST', headers, body: '{}' };
  const [summary, status] = await Promise.all([
    requestJson(WORKBUDDY_URL('/billing/meter/get-user-resource-summary'), init),
    requestJson(WORKBUDDY_URL('/v2/billing/meter/checkin-activity-status'), init, 2500).catch(() => null),
  ]);
  const result = normalizeWorkbuddy(summary);
  if (!result) throw new Error('WorkBuddy 响应中没有可用的套餐容量字段');
  const data = status?.data;
  if (status?.code === 0 && data?.active === true && typeof data.today_checked_in === 'boolean'
    && typeof data.daily_credit === 'number' && Number.isFinite(data.daily_credit) && data.daily_credit > 0) {
    return { ...result, dailyReward: { amount: data.daily_credit, claimed: data.today_checked_in } };
  }
  return result;
}

const TOOLS = [
  {
    name: 'credits_status',
    inputSchema: {
      type: 'object',
      properties: { agent: { type: 'string', enum: ['workbuddy'] } },
    },
  },
  { name: 'workbuddy_credits', description: '读取 WorkBuddy 当前套餐积分（已用 / 总量 / 剩余）', inputSchema: { type: 'object', properties: {} } },
];

async function callTool(name, args = {}) {
  const pick = async (fn) => {
    try {
      return { ok: true, value: await fn() };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), status: error?.status ?? null };
    }
  };
  if (name === 'workbuddy_credits') {
    const r = await pick(fetchWorkbuddy);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  }
  if (name === 'credits_status') {
    const want = args.agent;
    if (want && want !== 'workbuddy') throw new Error('Unsupported agent');
    const r = await pick(fetchWorkbuddy);
    if (!r.ok) throw new Error(r.error);
    return { workbuddy: r.value };
  }

  throw new Error(`未知工具：${name}`);
}

function textResult(value, isError = false) {
  return {
    content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    ...(isError ? {} : { structuredContent: value }),
    isError,
  };
}

function handleMessage(msg) {
  if (!msg || typeof msg !== 'object' || msg.id === undefined) return null; // 通知无需响应
  const { id, method, params } = msg;
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (method === 'initialize') {
    return reply({ protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: SERVER_INFO });
  }
  if (method === 'tools/list') return reply({ tools: TOOLS });
  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments ?? {};
    return callTool(name, args)
      .then((value) => reply(textResult(value)))
      .catch((error) => reply(textResult(error.message, true)));
  }
  return fail(-32601, `不支持的方法：${method}`);
}

function startStdio() {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) {
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON 解析失败' } })}\n`);
          newline = buffer.indexOf('\n');
          continue;
        }
        void Promise.resolve(handleMessage(msg)).then((response) => {
          if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
        });
      }
      newline = buffer.indexOf('\n');
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

/** 可选 HTTP 模式（部署成常驻服务时用）：POST /mcp，单个 JSON-RPC 消息 */
function startHttp(port) {
  createServer((req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    let body = '';
    req.on('data', (chunk) => { body += chunk; if (body.length > 65536) req.destroy(); });
    req.on('end', () => {
      let msg;
      try {
        msg = JSON.parse(body);
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid json' }));
        return;
      }
      Promise.resolve(handleMessage(msg)).then((response) => {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response ?? { jsonrpc: '2.0', id: null }));
      });
    });
  }).listen(port, '127.0.0.1', () => {
    process.stderr.write(`[mcp-credits] http://127.0.0.1:${port}/mcp\n`);
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain || process.argv.includes('--stdio')) {
  const httpIdx = process.argv.indexOf('--http');
  if (httpIdx >= 0) startHttp(Number(process.argv[httpIdx + 1]) || 8787);
  else startStdio();
}
