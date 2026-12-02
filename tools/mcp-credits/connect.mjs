#!/usr/bin/env node
// 一键把 mcp-credits 接入本地 AgentDashboard（默认连接 8642，可用 AGENTDASH_CORE_PORT 覆盖）：
//   1. 本地原子更新 mcp.json，登记服务 credits 并显式声明 WORKBUDDY_* 环境变量透传（保留已有其它服务）
//   2. 经 PUT /api/settings 绑定 workbuddy 到 credits/workbuddy_credits（可选 --workbuddy 阈值与 --disable-fallback）
//   3. 经 POST /api/credits/mcp/probe 做只读探测，确认服务能启动并列出工具
//   4. 检查当前进程是否已提供 WORKBUDDY_COOKIE / WORKBUDDY_TOKEN，并给出下一步提示
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function resolveDataDir(env = process.env) {
  const override = env.AGENTDASH_DATA_DIR?.trim();
  return override ? resolve(override) : resolve(env.APPDATA ?? join(homedir(), '.config'), 'AgentDashboard');
}

export function buildCreditsServerEntry(serverPath, execPath = process.execPath) {
  return {
    command: [execPath, serverPath],
    // core 子进程只继承系统必需变量，WorkBuddy 凭据须通过白名单占位符显式透传
    env: {
      WORKBUDDY_COOKIE: '${WORKBUDDY_COOKIE}',
      WORKBUDDY_TOKEN: '${WORKBUDDY_TOKEN}',
    },
  };
}

export function mergeCreditsMcp(rawDoc, serverPath, execPath = process.execPath) {
  const existing = rawDoc && typeof rawDoc === 'object' && !Array.isArray(rawDoc)
    && rawDoc.mcpServers && typeof rawDoc.mcpServers === 'object' && !Array.isArray(rawDoc.mcpServers)
    ? rawDoc.mcpServers
    : {};
  return {
    mcpServers: {
      ...existing,
      credits: buildCreditsServerEntry(serverPath, execPath),
    },
  };
}

export function writeCreditsMcpFile(mcpPath, serverPath, execPath = process.execPath) {
  let existing = {};
  if (existsSync(mcpPath)) {
    try {
      existing = JSON.parse(readFileSync(mcpPath, 'utf8'));
    } catch {
      throw new Error(`现有 ${mcpPath} 不是合法 JSON，请先修正后再运行`);
    }
  }
  const next = mergeCreditsMcp(existing, serverPath, execPath);
  const dir = dirname(mcpPath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${mcpPath}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  renameSync(tmp, mcpPath);
  return next;
}

export function parseConnectArgs(argv) {
  const flag = (name) => argv.includes(name);
  const opt = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
  };
  const workbuddyRaw = opt('--workbuddy');
  let threshold = null;
  if (workbuddyRaw !== null) {
    const n = Number(workbuddyRaw);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`--workbuddy 需要一个正数，收到「${workbuddyRaw}」`);
    threshold = { value: n, period: opt('--period') ?? 'month' };
  }
  return { disableFallback: flag('--disable-fallback'), threshold };
}

async function main() {
  const parsed = parseConnectArgs(process.argv.slice(2));
  const corePort = Number(process.env.AGENTDASH_CORE_PORT) || 8642;
  const base = `http://127.0.0.1:${corePort}`;
  const serverPath = fileURLToPath(new URL('./server.mjs', import.meta.url)).replace(/\\/g, '/');
  const dataDir = resolveDataDir();
  const mcpPath = join(dataDir, 'mcp.json');

  async function getJson(path) {
    const res = await fetch(`${base}${path}`);
    if (!res.ok) throw new Error(`GET ${path} → HTTP ${res.status}`);
    return res.json();
  }
  async function putJson(path, body) {
    const res = await fetch(`${base}${path}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`PUT ${path} → HTTP ${res.status}: ${await res.text()}`);
    return res.json();
  }

  // 1. 直接本地原子写入 mcp.json（core 不再提供 HTTP 写命令入口）
  writeCreditsMcpFile(mcpPath, serverPath);
  console.log(`✓ 已写入本机 ${mcpPath} → ${serverPath}`);

  // 2. 如 core 正在运行，继续绑定设置并做只读探测
  const health = await fetch(`${base}/api/runtime`).catch(() => null);
  if (!health || !health.ok) {
    console.error(`✗ 连不上 AgentDashboard core（${base}）`);
    console.error('  mcp.json 已更新；请先启动 dashboard（桌面版或 npm run serve）后重跑以完成绑定和探测。');
    console.error(`  端口以 ${join(dataDir, 'runtime.json')} 为准，可用 AGENTDASH_CORE_PORT 指定。`);
    process.exitCode = 1;
    return;
  }

  const settings = await getJson('/api/settings');
  const credits = { ...(settings.credits ?? {}) };
  credits.workbuddy = { server: 'credits', tool: 'workbuddy_credits' };
  if (parsed.disableFallback) credits.localFallback = false;
  if (parsed.threshold) {
    credits.creditThresholds = { ...(credits.creditThresholds ?? {}), workbuddy: parsed.threshold };
  }
  await putJson('/api/settings', { ...settings, credits });

  // 3. 只读探测：确认服务能启动并列出工具
  const probe = await fetch(`${base}/api/credits/mcp/probe`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ servers: ['credits'] }),
  }).then((r) => r.json());
  const report = probe?.servers?.[0];
  const tools = report?.tools?.map((t) => t.name) ?? [];

  if (parsed.threshold) console.log('✓ 周期阈值：', JSON.stringify({ workbuddy: parsed.threshold }));
  if (report?.health === 'ok') {
    console.log(`✓ 服务可启动，工具：${tools.join(' ')}`);
  } else {
    console.log('✗ 服务探测失败：', report?.note ?? '无响应');
  }

  // 4. 凭据提示
  const missing = [];
  if (!process.env.WORKBUDDY_COOKIE && !process.env.WORKBUDDY_TOKEN) missing.push('WORKBUDDY_COOKIE / WORKBUDDY_TOKEN');
  if (missing.length > 0) {
    console.log('');
    console.log('下一步：在启动 dashboard 的环境设置凭据（值不要提交到仓库）：');
    console.log('  $env:WORKBUDDY_TOKEN = Read-Host "输入 WorkBuddy Token" -MaskInput');
    console.log(`  当前进程缺少：${missing.join('、')}`);
  }
  console.log('');
  console.log('凭据检查命令（本机执行）：node tools/mcp-credits/check.mjs');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  main().catch((err) => {
    console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
