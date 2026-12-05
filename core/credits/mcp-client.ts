// 最小 MCP 客户端：只实现额度读取需要的 tools/list + tools/call。
// - stdio：spawn 子进程，行分隔 JSON-RPC（与 codex app-server 同款 framing）
// - http：Streamable HTTP，POST JSON-RPC，响应为 application/json 或 SSE
// 不保存任何凭据；env 只继承系统必需变量，其余只允许配置里显式给出的键（${VAR} 引用本机环境变量）。
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { McpServerConfig } from './types.js';

const PROTOCOL_VERSION = '2025-06-18';
const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
const MAX_HTTP_RESPONSE_BYTES = 512 * 1024;
const ALLOWED_ENV_PREFIX = /^(?:WORKBUDDY_|AGENTDASH_)/;

/** 仅允许展开显式白名单前缀的环境变量，避免 MCP 配置借 ${VAR} 外泄任意宿主凭据 */
export function isAllowedMcpEnvVar(name: string): boolean {
  return ALLOWED_ENV_PREFIX.test(name);
}

/** 校验 HTTP MCP 端点：允许 https（排除链路本地/元数据地址）或显式本机回环 http，拒绝内嵌凭据 */
export function isSafeMcpHttpUrl(raw: string): boolean {
  if (!raw || raw.length > 1024 || /[\s\\]/.test(raw)) return false;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    if (/^(?:0\.0\.0\.0|169\.254\.\d+\.\d+|\[::\]|\[fe[89ab][0-9a-f]:)/i.test(host)) return false;
    return url.protocol === 'https:' || (url.protocol === 'http:' && (host === '127.0.0.1' || host === '[::1]'));
  } catch {
    return false;
  }
}

export interface ToolDef {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface McpToolResult {
  /** 结构化的 JSON 结果（content 里的 JSON 文本或 structuredContent） */
  value: unknown;
}

export interface McpSession {
  listTools(): Promise<ToolDef[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult>;
  close(): void;
}

type RpcResponse = { id?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } };

/** 把白名单前缀的 ${VAR} / $VAR 替换成本机环境变量；非白名单变量不展开 */
export function expandEnv(value: string, env: NodeJS.ProcessEnv = process.env): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (_all, a: string | undefined, b: string | undefined) => {
      const name = a ?? b ?? '';
      return isAllowedMcpEnvVar(name) ? (env[name] ?? '') : '';
    });
}

/** MCP InitializeResult → 客户端所需的全部状态 */
function parseInitialize(result: unknown): void {
  if (typeof result !== 'object' || result === null) throw new Error('MCP initialize 返回无效');
}

/** 从 tools/call 结果里取出可解析的 JSON 值（structuredContent 优先，其次首个 JSON 文本） */
export function extractToolValue(result: unknown): unknown {
  if (typeof result !== 'object' || result === null) throw new Error('MCP 工具结果为空');
  const rec = result as Record<string, unknown>;
  if (rec['isError'] === true) {
    const text = contentTexts(rec).join(' ') || '工具执行失败';
    throw new Error(text.slice(0, 200));
  }
  if (rec['structuredContent'] !== undefined && rec['structuredContent'] !== null) return rec['structuredContent'];
  for (const text of contentTexts(rec)) {
    try {
      return JSON.parse(text);
    } catch {
      // 继续找下一个文本块
    }
  }
  const joined = contentTexts(rec).join('\n');
  throw new Error(joined ? 'MCP 工具返回的不是 JSON' : 'MCP 工具返回无内容');
}

function contentTexts(rec: Record<string, unknown>): string[] {
  const content = Array.isArray(rec['content']) ? rec['content'] : [];
  const out: string[] = [];
  for (const item of content) {
    if (typeof item === 'object' && item !== null
      && (item as Record<string, unknown>)['type'] === 'text'
      && typeof (item as Record<string, unknown>)['text'] === 'string') {
      out.push((item as Record<string, unknown>)['text'] as string);
    }
  }
  return out;
}

class StdioSession implements McpSession {
  private nextId = 1;
  private buffer = '';
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private readonly ready: Promise<void>;
  private closed = false;

  constructor(private readonly child: ChildProcessWithoutNullStreams, timeoutMs: number) {
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.onData(chunk));
    child.stderr.resume();
    child.on('error', (err) => this.failAll(err));
    child.on('exit', () => this.failAll(new Error('MCP 服务进程已退出')));
    this.ready = this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'agent-dashboard', version: '0.1.1' },
    }, timeoutMs).then((result) => {
      parseInitialize(result);
      this.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    });
  }

  private send(message: Record<string, unknown>): void {
    if (this.closed) throw new Error('MCP 会话已关闭');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_MESSAGE_BYTES) {
      this.failAll(new Error('MCP 响应过大'));
      return;
    }
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.onMessage(line);
      newline = this.buffer.indexOf('\n');
    }
  }

  private onMessage(line: string): void {
    let message: RpcResponse;
    try {
      message = JSON.parse(line) as RpcResponse;
    } catch {
      return;
    }
    if (typeof message.id !== 'number') return;
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    if (message.error) {
      entry.reject(new Error(String(message.error.message ?? 'MCP 调用失败').slice(0, 200)));
    } else {
      entry.resolve(message.result);
    }
  }

  private failAll(err: Error): void {
    this.closed = true;
    // 会话作废不等于进程已退出（如「响应过大」时子进程仍在运行）：回收，避免遗留进程
    try { this.child.kill(); } catch { /* 进程已退出 */ }
    for (const [, entry] of this.pending) entry.reject(err);
    this.pending.clear();
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP ${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try {
        this.send({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async listTools(): Promise<ToolDef[]> {
    await this.ready;
    const result = await this.request('tools/list', {}, 8000);
    const tools = typeof result === 'object' && result !== null
      ? (result as Record<string, unknown>)['tools'] : null;
    return Array.isArray(tools) ? tools.filter((t): t is ToolDef =>
      typeof t === 'object' && t !== null && typeof (t as Record<string, unknown>)['name'] === 'string') : [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    await this.ready;
    const result = await this.request('tools/call', { name, arguments: args }, 8000);
    return { value: extractToolValue(result) };
  }

  close(): void {
    this.closed = true;
    try { this.child.kill(); } catch { /* 进程已退出 */ }
  }
}

class HttpSession implements McpSession {
  private sessionId: string | null = null;
  private nextId = 1;

  constructor(private readonly base: string, private readonly headers: Record<string, string>,
    private readonly timeoutMs: number) {}

  private async post(body: Record<string, unknown>): Promise<Response> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...this.headers,
    };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    // redirect:'error'：不跟随跳转，避免把认证头与请求体带到另一个地址
    const res = await fetch(this.base, {
      method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(this.timeoutMs),
      redirect: 'error',
    });
    const assigned = res.headers.get('mcp-session-id');
    if (assigned) this.sessionId = assigned;
    return res;
  }

  private async rpc(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    const res = await this.post({ jsonrpc: '2.0', id, method, params });
    if (!res.ok) throw new Error(`MCP HTTP ${res.status}`);
    const type = res.headers.get('content-type') ?? '';
    const text = await readBoundedText(res, MAX_HTTP_RESPONSE_BYTES);
    const response = type.includes('text/event-stream')
      ? parseSseText(text, id)
      : JSON.parse(text) as RpcResponse;
    if (response.error) throw new Error(String(response.error.message ?? 'MCP 调用失败').slice(0, 200));
    return response.result;
  }

  async listTools(): Promise<ToolDef[]> {
    parseInitialize(await this.rpc('initialize', {
      protocolVersion: PROTOCOL_VERSION, capabilities: {},
      clientInfo: { name: 'agent-dashboard', version: '0.1.1' },
    }));
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => undefined);
    const result = await this.rpc('tools/list', {});
    const tools = typeof result === 'object' && result !== null
      ? (result as Record<string, unknown>)['tools'] : null;
    return Array.isArray(tools) ? tools.filter((t): t is ToolDef =>
      typeof t === 'object' && t !== null && typeof (t as Record<string, unknown>)['name'] === 'string') : [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    return { value: extractToolValue(await this.rpc('tools/call', { name, arguments: args })) };
  }

  close(): void { /* 无长连接 */ }
}

/** 流式限制 HTTP MCP 响应体体积，防止恶意或异常端点拖垮内存 */
async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new Error('MCP HTTP 响应体超出大小限制');
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
    return Buffer.from(merged).toString('utf8');
  } finally {
    reader.releaseLock();
  }
}

/** SSE 响应里取首个 id 匹配的消息 */
function parseSseText(text: string, id: number): RpcResponse {
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('\n');
    if (!data) continue;
    try {
      const message = JSON.parse(data) as RpcResponse;
      if (message.id === id) return message;
    } catch {
      // 跳过无法解析的事件
    }
  }
  throw new Error('MCP SSE 响应中没有对应的结果');
}

/**
 * 子进程只继承启动进程所必需的系统变量；其余环境变量（含各类 token）不自动透传，
 * 需要时在服务配置的 env 里用 ${VAR} 显式引用。Windows 变量名不区分大小写，按大写比较。
 */
const INHERITED_ENV = new Set([
  // 进程启动与系统目录
  'PATH', 'PATHEXT', 'COMSPEC', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'OS',
  'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS',
  // 用户与临时目录
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN',
  'USERDOMAIN_ROAMINGPROFILE', 'LOGONSERVER', 'SESSIONNAME', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMDATA', 'ALLUSERSPROFILE', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432', 'TEMP', 'TMP', 'TMPDIR',
  // Shell、区域与显示
  'SHELL', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TERM', 'DISPLAY',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR',
  // 网络代理与证书：MCP 服务联网所需
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
].map((name) => name.toUpperCase()));

/** 子进程环境 = 系统必需变量 + 配置显式给出的键（值里的 ${VAR} 仍从完整宿主环境解析） */
export function childEnv(source: NodeJS.ProcessEnv, extra: Record<string, string> | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && INHERITED_ENV.has(key.toUpperCase())) env[key] = value;
  }
  for (const [key, value] of Object.entries(extra ?? {})) env[key] = expandEnv(value, source);
  return env;
}

/** 按配置建立会话；调用方负责 close()。失败时抛出，由 provider 映射为 health。 */
export async function openMcpSession(config: McpServerConfig,
  options: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<McpSession> {
  const source = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? 12000;
  if (config.type === 'http') {
    if (!isSafeMcpHttpUrl(config.url)) throw new Error('MCP HTTP 端点仅允许 HTTPS 或本机回环地址');
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(config.headers ?? {})) headers[key] = expandEnv(value, source);
    return new HttpSession(config.url, headers, timeoutMs);
  }
  const env = childEnv(source, config.env);
  const [command, ...baseArgs] = config.command;
  const child = spawn(command, [...baseArgs, ...(config.args ?? [])], {
    env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  }) as ChildProcessWithoutNullStreams;
  return new StdioSession(child, timeoutMs);
}

/** 关闭会话；子进程已退出时忽略错误 */
export function closeQuietly(session: McpSession): void {
  try {
    session.close();
  } catch {
    // 已退出
  }
}
