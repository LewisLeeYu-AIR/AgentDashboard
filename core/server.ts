import { createToolProviders } from './providers/tool-agents.js';
// HTTP 服务（docs/02 §6/§7/T13）：
// - 只绑定 127.0.0.1，默认端口 8642，被占用回退随机；实际端口写入 runtime.json
// - GET /api/snapshot（TTL+单飞+退避）、POST /api/refresh（绕过 TTL 与退避）
// - GET/PUT /api/settings、GET /api/runtime
// - 浏览器模式托管 dist/web 静态资源（与 API 同源，不开 CORS）
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentSnapshot, AppSettings, RuntimeInfo, SnapshotSet, UsageProvider } from './types.js';
import { isAppSettings } from './guards.js';
import { SnapshotCache } from './cache.js';
import { BackoffRegistry } from './backoff.js';
import { aggregate } from './aggregate.js';
import { SnapshotHistory } from './history.js';
import {
  clearRuntime,
  defaultPaths,
  loadSettingsReport,
  newRuntime,
  saveRuntime,
  saveSettings,
  writeFileAtomic,
  type CorePaths,
} from './config.js';
import { createProviders, type ProviderOptions as ProvidersOptions } from './providers/index.js';
import { parseMockScenarios } from './providers/mock.js';
import { readMcpFile, redactMcpServers } from './credits/config.js';
import { BaselineStore } from './credits/baseline.js';
import { CreditSchedule, isCreditAgent } from './credits/schedule.js';
import { probeMcpServers } from './credits/credits-provider.js';
import { createTokenMeter, type TokenMeter, type UsageScope } from './token-meter/index.js';
import { periodRange, validateRange, type MeterPeriod } from './token-meter/periods.js';
import { attachTokenBurn } from './token-meter/integration.js';
import { isQuotaSource, QUOTA_ID_PREFIX, quotaSourceError, type QuotaSource } from './quota-sources.js';
import { createQuotaProvider, decorateQuotaSnapshot } from './providers/custom-quota.js';
import { isLaunchTool, type LaunchResult, type LaunchTool } from './agent-launch-contract.js';
import { AgentNewsService } from './agent-news.js';
import { launchLocalAgent } from './agent-launch.js';

const BODY_LIMIT = 64 * 1024;
const DEFAULT_PORT = 8642;

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

export interface CoreOptions {
  paths?: CorePaths;
  providers?: UsageProvider[];
  /** 自定义 provider 时是否一并启用积分 provider（默认仅在内置 provider 模式下启用） */
  credits?: ProvidersOptions | false;
  /** 浏览器模式静态资源目录；null 关闭托管。默认 dist/web（与 core 产物同级） */
  staticDir?: string | null;
  desiredPort?: number;
  /** 测试可注入隔离日志；自定义 providers 时默认不扫描用户目录。 */
  tokenMeter?: TokenMeter | null;
  launchAgent?: (tool: LaunchTool) => Promise<LaunchResult>;
}

export interface CoreHandle {
  port: number;
  runtime: RuntimeInfo;
  close(): Promise<void>;
}

const STATIC_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'x-content-type-options': 'nosniff',
    // 同源访问：不开 CORS（docs/02 §7）
  });
  res.end(text);
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * 所有 /api/ 路由的统一门槛：
 * - Host 必须是回环地址：防 DNS 重绑定（外域解析到 127.0.0.1 后同源读取本机数据）
 * - Origin 存在时必须与 Host 同源：拦跨站 POST（简单请求不触发预检）
 * - 浏览器标记 cross-site 的请求一律拒绝：GET 子资源不带 Origin，只能靠此头识别跨站
 */
function isLocalApiRequest(req: IncomingMessage): boolean {
  const host = req.headers.host;
  const site = req.headers['sec-fetch-site'];
  return typeof host === 'string' && /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(host)
    && (!req.headers.origin || req.headers.origin === `http://${host}`)
    && (site === undefined || site === 'same-origin' || site === 'none');
}

/** 在 isLocalApiRequest 之上再要求 JSON 请求体：读取请求体的写操作使用 */
function isLocalJsonRequest(req: IncomingMessage): boolean {
  return isLocalApiRequest(req)
    && req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() === 'application/json';
}

const isPersistentAgent = (id: string): boolean => !id.startsWith(QUOTA_ID_PREFIX);

function serveStatic(root: string, pathname: string, res: ServerResponse): boolean {
  // 归一化后必须仍在 root 内，防止路径穿越（必须带分隔符比较，避免 web-evil 前缀绕过）
  const target = resolve(root, `.${pathname}`);
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
  if (target !== root && !target.startsWith(rootPrefix)) {
    sendJson(res, 403, { error: 'forbidden' });
    return true;
  }
  const candidates = existsSync(target) && statSync(target).isFile()
    ? [target]
    // SPA：无扩展名的路由回退 index.html（如设置窗 /settings）
    : extname(target) === '' ? [join(root, 'index.html')] : [];
  const file = candidates.find((f) => existsSync(f) && statSync(f).isFile());
  if (!file) return false;
  res.writeHead(200, {
    'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream',
    'cache-control': 'no-cache',
    'content-security-policy': STATIC_CSP,
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
  });
  const stream = createReadStream(file);
  // 文件在 stat 之后被删除或读取中断：error 事件必须有人接，
  // 否则会冒泡为未捕获异常（core 运行在 Electron 主进程内，会连带整个应用退出）。
  stream.on('error', () => {
    if (res.headersSent) res.destroy();
    else sendJson(res, 500, { error: 'internal error' });
  });
  stream.pipe(res);
  return true;
}

function listenOn(server: Server, port: number): Promise<number> {
  return new Promise((res, rej) => {
    const onError = (err: Error): void => {
      server.off('listening', onListen);
      rej(err);
    };
    const onListen = (): void => {
      server.off('error', onError);
      const addr = server.address();
      res(typeof addr === 'object' && addr !== null ? addr.port : port);
    };
    server.once('error', onError);
    server.once('listening', onListen);
    server.listen(port, '127.0.0.1');
  });
}

export async function startCore(opts: CoreOptions = {}): Promise<CoreHandle> {
  const paths = opts.paths ?? defaultPaths();
  const news = new AgentNewsService(paths.dir);
  const launchAgent = opts.launchAgent ?? launchLocalAgent;
  const pendingLaunches = new Map<LaunchTool, Promise<LaunchResult>>();
  const loadedSettings = loadSettingsReport(paths);
  const settingsRef: { current: AppSettings } = { current: loadedSettings.settings };
  // 配置文件损坏：设置回退默认值，但沿用 manual.json 的非 agent 错误通道如实上报，保存成功后清除。
  let configErrors: SnapshotSet['errors'] = loadedSettings.error === null ? []
    : [{ agentId: '(config)', code: 'config-invalid', message: loadedSettings.error }];
  const persistSettings = (next: AppSettings): void => {
    saveSettings(paths, next);
    settingsRef.current = next;
    configErrors = [];
  };
  const baselines = new BaselineStore(paths.credits, writeFileAtomic);
  const globalMockMode = !opts.providers && parseMockScenarios(process.env['AGENTDASH_SCENARIO']).global !== null;
  const initialProviders = opts.providers ?? createProviders(process.env, opts.credits === false ? {}
    : { credits: () => settingsRef.current, mcpPath: paths.mcp, baselines, ...(opts.credits ?? {}) });
  const getProviders = () => opts.providers ?? (globalMockMode
    ? initialProviders
    : [...initialProviders.filter(p => !p.id.startsWith('hermes:') && !p.id.startsWith('deepseek-harness:')), ...createToolProviders()]);
  let counterPeriodVersion = 0;
  const backoff = new BackoffRegistry();
  const history = new SnapshotHistory(paths.history);
  const quotaHistory = new SnapshotHistory(null);
  const demoMeter: TokenMeter = {
    sync: async () => {},
    query: async (_scope, range) => ({
      summaries: [], range, coverage: 'unknown', coverageLabel: '演示模式', syncedAt: null, issues: [],
    }),
  };
  const meter = opts.tokenMeter !== undefined ? opts.tokenMeter
    : globalMockMode ? demoMeter
    : opts.providers ? null
    : createTokenMeter({ directory: join(paths.dir, 'token-meter') });
  const meterAbort = new AbortController();
  let meterFlight: Promise<void> | null = null;
  let pendingSnapshots = 0;
  const syncTokens = (): void => {
    if (!meter || meterFlight || meterAbort.signal.aborted) return;
    meterFlight = (async () => {
      // 每批让出事件循环；额度刷新与日志回填互不等待。
      const deadline = Date.now() + 30_000;
      do {
        await meter.sync({ signal: meterAbort.signal, budgetMs: 200 });
        const report = await meter.query({}, periodRange('day'));
        // 写锁被其他进程占用（如 CLI 正在回填）时本轮无法推进：停止自旋，下一次快照轮询再试
        const writerBusy = report.issues.some((issue) => issue.code === 'checkpoint-writer-busy');
        if (report.coverage !== 'warming' || writerBusy || meterAbort.signal.aborted) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      } while (Date.now() < deadline);
      if (pendingSnapshots === 0) cache.invalidate(false); // 在途快照会直接投影最新计量。
    })().catch(() => { /* 计量错误通过独立接口展示，不改变额度 health。 */ })
      .finally(() => { meterFlight = null; });
  };

  const cache = new SnapshotCache({
    ttlMs: () => settingsRef.current.refreshIntervalSec * 1000,
    load: (force) => loadSnapshot(force),
    persistPath: paths.lastKnown,
    shouldPersistAgent: isPersistentAgent,
  });
  const creditSchedule = new CreditSchedule(cache.peek()?.agents);
  // Token 回填及口径修改可清空整份快照；积分缓存独立保留，避免被连带提前查询。
  const creditCarry = new Map(cache.peek()?.agents.filter((agent) => isCreditAgent(agent.id))
    .map((agent) => [agent.id, agent] as const) ?? []);
  let creditErrors = cache.peek()?.errors.filter((error) => isCreditAgent(error.agentId)) ?? [];

  const providerScopes = new Map<string, string | undefined>();
  const quotaCarry = new Map<string, AgentSnapshot>();
  const loadSnapshot = (force = false): Promise<SnapshotSet> => {
    const quotaSources = new Map<string, QuotaSource>((settingsRef.current.quotaSources ?? []).filter((source) => source.enabled)
      .map((source) => [`${QUOTA_ID_PREFIX}${source.id}`, source]));
    const providers = [...getProviders(), ...[...quotaSources.values()].map((source) => createQuotaProvider(source))];
    const periodVersion = counterPeriodVersion;
    const selectedPeriod = settingsRef.current.tokenCounterPeriod;
    syncTokens();
    const ids = providers.map((p) => p.id);
    // 手动刷新（force）不受退避限制（docs/02 §6）
    const skip = force
      ? new Set<string>()
      : new Set(ids.filter((id) => backoff.isBlocked(id)));
    const last = cache.peek();
    if (!force) {
      for (const id of ids) {
        if (isCreditAgent(id) && !creditSchedule.due(id, settingsRef.current.credits)
          && creditCarry.has(id)) skip.add(id);
      }
    }
    // 全部 provider 都在退避：直接复用上次聚合结果（手动刷新会落入下面的真实取数）
    const carry = new Map(last?.agents.map((a) => [a.id, a] as const) ?? []);
    for (const [id, agent] of creditCarry) carry.set(id, agent);
    for (const [id, agent] of quotaCarry) carry.set(id, agent);
    for (const provider of providers) {
      if (provider.cacheScope !== undefined && providerScopes.get(provider.id) !== provider.cacheScope) {
        carry.delete(provider.id); skip.delete(provider.id); backoff.recordSuccess(provider.id);
        quotaCarry.delete(provider.id);
        quotaHistory.forget(provider.id);
      }
      providerScopes.set(provider.id, provider.cacheScope);
    }
    pendingSnapshots += 1;
    return aggregate({
      providers,
      manualPath: paths.manual,
      skip,
      carry,
      tokenCounterPeriod: settingsRef.current.tokenCounterPeriod,
      onProviderResult: (id, ok) => {
        // 旧口径的在途请求结束时，也不能覆盖新口径的退避状态。
        if (periodVersion !== counterPeriodVersion) return;
        if (isCreditAgent(id)) creditSchedule.record(id);
        if (ok) backoff.recordSuccess(id);
        else backoff.recordFailure(id);
      },
    }).then(async (snapshot) => {
      // 沿用积分数据时保留错误说明和原始 fetchedAt。
      snapshot = { ...snapshot,
        agents: snapshot.agents.map((agent) => {
          const quotaSource = quotaSources.get(agent.id);
          if (quotaSource) {
            const failed = snapshot.errors.find((error) => error.agentId === agent.id);
            const noReading = agent.health !== 'ok' && !quotaCarry.has(agent.id);
            const decorated = decorateQuotaSnapshot({ ...agent, ...(noReading ? { hasReading: false } as const : {}),
              degraded: failed?.message ?? agent.degraded }, quotaSource);
            if (periodVersion === counterPeriodVersion && (agent.health === 'ok' || quotaCarry.has(agent.id))) {
              quotaCarry.set(agent.id, decorated);
            }
            return decorated;
          }
          return isCreditAgent(agent.id)
            ? { ...agent, refreshIntervalSec: creditSchedule.interval(agent.id, settingsRef.current.credits) } : agent;
        }),
        errors: [...snapshot.errors, ...configErrors, ...creditErrors.filter((error) => skip.has(error.agentId))],
      };
      if (periodVersion === counterPeriodVersion) {
        for (const agent of snapshot.agents) if (isCreditAgent(agent.id)) creditCarry.set(agent.id, agent);
        creditErrors = snapshot.errors.filter((error) => isCreditAgent(error.agentId));
      }
      if (meter) {
        snapshot = { ...snapshot, agents: await Promise.all(snapshot.agents.map(async (agent) => {
          try { return await attachTokenBurn(agent, meter, selectedPeriod); }
          catch { return agent; }
        })) };
      }
      if (periodVersion === counterPeriodVersion) {
        history.record({ ...snapshot, agents: snapshot.agents.filter(agent => isPersistentAgent(agent.id)) });
        quotaHistory.record({ ...snapshot, agents: snapshot.agents.filter(agent => quotaSources.has(agent.id)) });
      }
      return snapshot;
    }).finally(() => { pendingSnapshots -= 1; });
  };

  const here = dirname(fileURLToPath(import.meta.url));
  const staticRoot = opts.staticDir === null
    ? null
    : opts.staticDir ?? resolve(here, '../web');

  const server = createServer((req, res) => {
    void handle(req, res).catch((err) => {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'internal error' });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const { pathname } = url;
    const method = req.method ?? 'GET';

    // 统一门槛先于任何 /api/ 处理：被拒的请求不读请求体、不触发取数
    if (pathname.startsWith('/api/') && !isLocalApiRequest(req)) {
      sendJson(res, 403, { error: '仅支持本机同源请求' });
      return;
    }

    if (pathname === '/api/agent-news' && method === 'GET') {
      const tool = url.searchParams.get('toolId');
      if (!isLaunchTool(tool)) { sendJson(res, 400, { error: '未知的 Agent' }); return; }
      sendJson(res, 200, url.searchParams.get('cached') === '1' ? news.cached(tool) : await news.refresh(tool));
      return;
    }
    if (pathname === '/api/tokens' && method === 'GET') {
      if (!meter) { sendJson(res, 503, { error: 'Token 计量未启用' }); return; }
      try {
        const allowed = ['agent', 'provider', 'account', 'plan', 'model', 'period', 'from', 'to', 'timezone'];
        for (const key of url.searchParams.keys()) {
          if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1) throw new Error('invalid-query');
        }
        const agent = url.searchParams.get('agent');
        if (agent && !['codex', 'zcode'].includes(agent)) throw new Error('invalid-agent');
        const period = url.searchParams.get('period') ?? 'last-7-days';
        if (!['day', 'calendar-week', 'rolling-5h', 'last-7-days', 'last-30-days', 'last-90-days'].includes(period)) throw new Error('invalid-period');
        const timeZone = url.searchParams.get('timezone') ?? 'Asia/Shanghai';
        const from = url.searchParams.get('from'), to = url.searchParams.get('to');
        if ((from === null) !== (to === null) || (from && url.searchParams.has('period'))) throw new Error('invalid-range');
        const range = from && to ? { from, to, timeZone } : periodRange(period as MeterPeriod, Date.now(), timeZone);
        validateRange(range, from ? 31 : undefined);
        const scope: Partial<UsageScope> = {};
        for (const [param, field] of [['agent', 'agentId'], ['provider', 'providerId'], ['account', 'accountRef'],
          ['plan', 'planRef'], ['model', 'modelId']] as const) {
          const value = url.searchParams.get(param);
          if (value !== null) {
            // 只接受可见字符，长度上限 256；拒绝控制字符随查询过滤词进入账本层。
            if (!value || value.length > 256 || /[\x00-\x1f\x7f]/.test(value)) throw new Error('invalid-filter');
            scope[field] = value;
          }
        }
        sendJson(res, 200, await meter.query(scope, range));
      } catch { sendJson(res, 400, { error: 'Token 查询参数无效，时间范围不得超过 31 天' }); }
      return;
    }

    if (pathname === '/api/history' && method === 'GET') {
      const data = history.read();
      sendJson(res, 200, { ...data, agents: [...data.agents.filter(a => a.agentId !== 'qoder' && isPersistentAgent(a.agentId)),
        ...quotaHistory.read().agents] });
      return;
    }

    if (pathname === '/api/snapshot' && method === 'GET') {
      sendJson(res, 200, await cache.get(false));
      return;
    }
    if (pathname === '/api/refresh' && method === 'POST') {
      if (!isLocalJsonRequest(req)) {
        sendJson(res, 403, { error: '刷新仅支持本机 JSON 请求' });
        return;
      }
      sendJson(res, 200, await cache.get(true));
      return;
    }
    if (pathname === '/api/agents/launch' && method === 'POST') {
      if (!req.headers.origin || !isLocalJsonRequest(req)) {
        sendJson(res, 403, { error: '启动工具仅支持本机同源请求' });
        return;
      }
      const body = await readJsonBody(req).catch(() => null);
      const toolId = body && typeof body === 'object' && Object.keys(body).length === 1 && 'toolId' in body
        ? body.toolId : null;
      if (!isLaunchTool(toolId)) {
        sendJson(res, 400, { error: '不支持此工具的启动请求' });
        return;
      }
      let pending = pendingLaunches.get(toolId);
      if (!pending) {
        pending = Promise.resolve().then(() => launchAgent(toolId))
          .catch(() => ({ error: '未能发起本机启动，请重试' }))
          .finally(() => pendingLaunches.delete(toolId));
        pendingLaunches.set(toolId, pending);
      }
      const result = await pending;
      sendJson(res, 'mode' in result ? 200 : 503, result);
      return;
    }
    if (pathname === '/api/settings' && method === 'GET') {
      sendJson(res, 200, settingsRef.current);
      return;
    }
    if (pathname === '/api/settings' && method === 'PUT') {
      if (!isLocalJsonRequest(req)) {
        sendJson(res, 403, { error: '保存设置仅支持本机同源 JSON 请求' });
        return;
      }
      const body = await readJsonBody(req);
      if (!isAppSettings(body)) {
        sendJson(res, 400, { error: 'settings 不符合契约' });
        return;
      }
      // Older clients omit the desktop preference on a full settings save.
      body.closeAction ??= settingsRef.current.closeAction;
      const periodChanged = body.tokenCounterPeriod !== settingsRef.current.tokenCounterPeriod;
      const creditsChanged = JSON.stringify(body.credits ?? {}) !== JSON.stringify(settingsRef.current.credits ?? {});
      const previousSources = settingsRef.current.quotaSources ?? [];
      const quotaChanged = JSON.stringify(body.quotaSources ?? []) !== JSON.stringify(previousSources);
      persistSettings(body);
      if (periodChanged || creditsChanged || quotaChanged) {
        counterPeriodVersion += 1;
        if (creditsChanged) creditSchedule.clear();
        if (quotaChanged) {
          for (const previous of previousSources) {
            const next = body.quotaSources?.find(source => source.id === previous.id);
            if (JSON.stringify(previous) !== JSON.stringify(next)) quotaHistory.forget(`${QUOTA_ID_PREFIX}${previous.id}`);
          }
          const enabled = new Set<string>((body.quotaSources ?? []).filter((source) => source.enabled)
            .map((source) => `${QUOTA_ID_PREFIX}${source.id}`));
          for (const id of providerScopes.keys()) {
            if (!isPersistentAgent(id) && !enabled.has(id)) {
              providerScopes.delete(id);
              quotaCarry.delete(id);
              backoff.recordSuccess(id);
            }
          }
        }
        cache.invalidate(creditsChanged);
      }
      sendJson(res, 200, body);
      return;
    }
    if (pathname === '/api/settings/close-action' && method === 'PUT') {
      if (!isLocalJsonRequest(req)) {
        sendJson(res, 403, { error: '需要本机 JSON 请求' });
        return;
      }
      const choice = await readJsonBody(req).catch(() => null);
      if (choice !== 'tray' && choice !== 'quit') {
        sendJson(res, 400, { error: '关闭方式无效' });
        return;
      }
      const next: AppSettings = { ...settingsRef.current, closeAction: choice };
      persistSettings(next);
      sendJson(res, 200, { closeAction: choice });
      return;
    }
    if (pathname === '/api/quota-sources/test' && method === 'POST') {
      if (!isLocalJsonRequest(req)) {
        sendJson(res, 403, { error: '额度测试仅支持本机同源 JSON 请求' });
        return;
      }
      const body = await readJsonBody(req).catch(() => null);
      if (!isQuotaSource(body)) {
        sendJson(res, 400, { error: quotaSourceError(body) });
        return;
      }
      sendJson(res, 200, await createQuotaProvider(body).read(AbortSignal.timeout(15_000)));
      return;
    }
    if (pathname === '/api/runtime' && method === 'GET') {
      sendJson(res, 200, runtime);
      return;
    }
    if (pathname === '/api/credits/mcp' && method === 'GET') {
      // 仅只读返回已加载配置，且对非 ${VAR} 模板的手写字面值脱敏；不再提供 HTTP 写入入口以消除本地命令执行面
      sendJson(res, 200, redactMcpServers(readMcpFile(paths.mcp)));
      return;
    }
    if (pathname === '/api/credits/mcp/probe' && method === 'POST') {
      if (!isLocalJsonRequest(req)) {
        sendJson(res, 403, { error: 'MCP 探测仅支持本机同源 JSON 请求' });
        return;
      }
      // 只读探测：列出服务与工具，帮助设置页挑选绑定；不调用任何工具
      const body = await readJsonBody(req);
      const servers = typeof body === 'object' && body !== null && Array.isArray((body as Record<string, unknown>)['servers'])
        && ((body as Record<string, unknown>)['servers'] as unknown[]).every((s) => typeof s === 'string')
        ? (body as { servers: string[] }).servers.slice(0, 8) : [];
      const all = readMcpFile(paths.mcp);
      const reports = await probeMcpServers(all, servers.length > 0 ? servers : Object.keys(all).slice(0, 8));
      sendJson(res, 200, { servers: reports });
      return;
    }
    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    if (method === 'GET' && staticRoot) {
      if (serveStatic(staticRoot, pathname === '/' ? '/index.html' : pathname, res)) return;
    }
    sendJson(res, 404, { error: 'not found' });
  }

  const rawEnvPort = process.env['AGENTDASH_PORT']?.trim();
  const parsedEnvPort = rawEnvPort !== undefined && rawEnvPort !== '' ? Number(rawEnvPort) : NaN;
  const envPort = Number.isInteger(parsedEnvPort) && parsedEnvPort >= 0 && parsedEnvPort <= 65535
    ? parsedEnvPort : DEFAULT_PORT;
  const desired = opts.desiredPort ?? envPort;
  let port: number;
  try {
    port = await listenOn(server, desired);
  } catch {
    // 端口被占用：回退随机端口（docs/02 §7 端口随机策略）
    port = await listenOn(server, 0);
  }
  const runtime = newRuntime(port);
  saveRuntime(paths, runtime);
  const creditTimer = setInterval(() => {
    const due = getProviders().some((provider) => isCreditAgent(provider.id)
      && creditSchedule.due(provider.id, settingsRef.current.credits));
    if (due) void cache.revalidate().catch(() => { /* 保留最后快照，下次到期检查重试。 */ });
  }, 60_000);
  creditTimer.unref();

  return {
    port,
    runtime,
    async close(): Promise<void> {
      clearInterval(creditTimer);
      meterAbort.abort();
      await meterFlight;
      await new Promise<void>((res) => {
        server.close(() => res());
        server.closeAllConnections?.();
      });
      clearRuntime(paths);
    },
  };
}

async function main(): Promise<void> {
  const handle = await startCore();
  console.log(
    `AgentDashboard core listening on http://127.0.0.1:${handle.port} (instanceId ${handle.runtime.instanceId})`,
  );
  const shutdown = (): void => {
    void handle.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// 直接运行（node dist/core/server.js 或 tsx core/server.ts）时启动；被 import 时不启动
const invoked = process.argv[1] ?? '';
if (invoked.endsWith('server.ts') || invoked.endsWith('server.js')) {
  void main();
}
