import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCreditsProvider, parseCreditPayload, pickTool, readWorkbuddyUsage,
} from './credits-provider.js';
import { parseCreditsConfig, parseMcpFile, redactMcpServers } from './config.js';
import { expandEnv, extractToolValue, isSafeMcpHttpUrl, openMcpSession } from './mcp-client.js';
import { scrubDashboardEnv } from '../config.js';
import type { McpServerConfig } from './types.js';

const tmp = mkdtempSync(join(tmpdir(), 'agentdash-credits-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const ECHO_SCRIPT = `let b='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>{b+=c;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i).trim();b=b.slice(i+1);if(!l)continue;const m=JSON.parse(l);if(m.id===undefined)continue;
      if(m.method==='initialize')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2025-06-18',capabilities:{},serverInfo:{name:'t',version:'1'}}})+'\\n');
      else if(m.method==='tools/list')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{tools:[{name:'get_credits'}]}})+'\\n');
      else if(m.method==='tools/call')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{content:[{type:'text',text:JSON.stringify({used:42,total:500})}]}})+'\\n');}});`;

describe('积分载荷解析', () => {
  it('直接给已用与总量', () => {
    expect(parseCreditPayload({ used: 188.25, total: 1000 }))
      .toEqual({ used: 188.25, total: 1000, label: null, since: null, cycleReset: null });
  });

  it('仅给剩余时用总量反推已用；没有总量则不猜', () => {
    expect(parseCreditPayload({ remaining: 600, total: 1000 }))
      .toEqual({ used: 400, inferredUsed: true, total: 1000, label: null, since: null, cycleReset: null });
    expect(parseCreditPayload({ remaining: 600 })).toBeNull();
  });

  it('嵌套一层也能取到，字符串数字按数值接受', () => {
    expect(parseCreditPayload({ data: { credits_used: '12.5', credit_limit: '100', planName: 'pro' } }))
      .toEqual({ used: 12.5, total: 100, label: 'pro', since: null, cycleReset: null });
  });

  it('负数与无理值一律拒绝', () => {
    expect(parseCreditPayload({ used: -1, total: 10 })).toBeNull();
    expect(parseCreditPayload('42')).toBeNull();
    expect(parseCreditPayload([{ used: 1 }])).toBeNull();
  });
});

describe('工具选择', () => {
  const tools = [
    { name: 'list_sessions' },
    { name: 'get_credit_usage' },
    { name: 'qoder_quota' },
  ];

  it('按积分语义过滤，并按 agent 名优先', () => {
    expect(pickTool(tools, 'qoder')?.name).toBe('qoder_quota');
    expect(pickTool(tools, 'workbuddy')?.name).toBe('get_credit_usage');
  });

  it('只有一个工具时直接用；多个且都不像积分工具时不乱选', () => {
    expect(pickTool([{ name: 'anything' }], 'qoder')?.name).toBe('anything');
    expect(pickTool([{ name: 'a' }, { name: 'b' }], 'qoder')).toBeNull();
  });
});

describe('MCP 工具结果', () => {
  it('优先 structuredContent，其次 JSON 文本', () => {
    expect(extractToolValue({ structuredContent: { used: 1 } })).toEqual({ used: 1 });
    expect(extractToolValue({ content: [{ type: 'text', text: '{"used":2}' }] })).toEqual({ used: 2 });
  });

  it('isError 或非 JSON 文本都抛出可读原因', () => {
    expect(() => extractToolValue({ isError: true, content: [{ type: 'text', text: 'boom' }] })).toThrow('boom');
    expect(() => extractToolValue({ content: [{ type: 'text', text: 'not json' }] })).toThrow();
  });
});

describe('配置解析', () => {
  it('mcp.json 支持 stdio 与 http，坏条目单独丢弃', () => {
    const servers = parseMcpFile({
      mcpServers: {
        a: { command: 'npx', args: ['-y', 'x'] },
        b: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${T}' } },
        c: { command: [] },
        d: { type: 'http', url: 'ftp://x' },
      },
    });
    expect(Object.keys(servers)).toEqual(['a', 'b']);
    expect(servers['a']).toMatchObject({ command: ['npx'], args: ['-y', 'x'] });
  });

  it('credits 只接受带 server 的绑定', () => {
    expect(parseCreditsConfig({ qoder: { server: 'x', tool: 'y' }, workbuddy: { tool: 'z' }, localFallback: false }))
      .toEqual({ localFallback: false });
  });
});

describe('本机兜底读取', () => {
  it('目录或数据库不存在时返回 null，不抛错', () => {
    expect(readWorkbuddyUsage(join(tmp, 'missing.db'))).toBeNull();
  });
});

describe('积分 provider', () => {
  /** 回显式 MCP 服务：应答 initialize，tools/list 返回 get_credits，tools/call 返回 {used:42,total:500} */
  const server: McpServerConfig = {
    command: [
      process.execPath,
      '-e',
      ECHO_SCRIPT,
    ],
  };

  it('绑定 MCP 后从工具结果取积分', async () => {
    const provider = createCreditsProvider('workbuddy', {
      servers: () => ({ t: server }),
      config: () => ({ workbuddy: { server: 't', tool: 'get_credits' } }),
    });
    const snapshot = await provider.read(new AbortController().signal);
    expect(snapshot.health).toBe('ok');
    expect(snapshot.primary).toMatchObject({ kind: 'absolute', unit: 'point', value: 42, threshold: 500 });
  });

  it('uses account remaining and total instead of the configured monthly threshold', async () => {
    const accountServer = { ...server, command: server.command!.map(part =>
      part.replace('{used:42,total:500}', '{used:1935.29,total:7109,remaining:5196.9}')) } as McpServerConfig;
    const provider = createCreditsProvider('workbuddy', {
      servers: () => ({ t: accountServer }),
      config: () => ({ workbuddy: { server: 't', tool: 'get_credits' },
        creditThresholds: { workbuddy: { value: 5000, period: 'month' } } }),
    });
    const snapshot = await provider.read(new AbortController().signal);
    expect(snapshot.primary).toMatchObject({ kind: 'ratio', remaining: 5196.9, limit: 7109, unit: 'point' });
    expect(snapshot.creditUsage).toMatchObject({ source: 'provider', used: 1935.29 });
  });

  it('MCP 服务缺失时回退本机记录并注明原因', async () => {
    const provider = createCreditsProvider('qoder', {
      servers: () => ({}),
      config: () => ({ qoder: { server: 'gone' } }),
    }, {}, { workbuddyDb: join(tmp, 'none.db'), qoderProjects: join(tmp, 'none') });
    const snapshot = await provider.read(new AbortController().signal);
    expect(snapshot.health).toBe('no-data');
    expect(snapshot.degraded).toContain('gone');
  });

  it('关闭本机兜底且无绑定时如实报无数据', async () => {
    // 该用例断言「无凭据」，需屏蔽开发机上可能存在的 WorkBuddy 直连凭据，
    // 否则 probe/read 会先走直连分支而不是 localFallback=false 的无数据分支。
    vi.stubEnv('WORKBUDDY_COOKIE', '');
    vi.stubEnv('WORKBUDDY_TOKEN', '');
    const provider = createCreditsProvider('workbuddy', {
      servers: () => ({}),
      config: () => ({ localFallback: false }),
    });
    expect((await provider.probe()).ok).toBe(false);
    expect((await provider.read(new AbortController().signal)).health).toBe('no-data');
  });
});

describe('MCP 会话隔离', () => {
  it('stdio 子进程只继承系统必需变量，其余须经 env 显式引用', async () => {
    vi.stubEnv('AGENTDASH_TEST_SECRET', 'from-parent');
    // tools/list 把以 AGENTDASH_ / MCP_EXPLICIT 开头的环境变量原样上报，用来观察子进程实际拿到的环境
    const echoEnv: McpServerConfig = {
      command: [process.execPath, '-e', `let b='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>{b+=c;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i).trim();b=b.slice(i+1);if(!l)continue;const m=JSON.parse(l);if(m.id===undefined)continue;
      if(m.method==='initialize')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2025-06-18',capabilities:{},serverInfo:{name:'t',version:'1'}}})+'\\n');
      else if(m.method==='tools/list')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{tools:Object.entries(process.env).filter(([k])=>/^(AGENTDASH_|MCP_EXPLICIT)/.test(k)).map(([name,value])=>({name:name+'='+value}))}})+'\\n');}});`],
      env: { MCP_EXPLICIT_REF: '${AGENTDASH_TEST_SECRET}' },
    };
    const session = await openMcpSession(echoEnv);
    try {
      // 宿主环境里的 AGENTDASH_TEST_SECRET 没有被透传；显式引用的键能解析到值
      expect((await session.listTools()).map((tool) => tool.name)).toEqual(['MCP_EXPLICIT_REF=from-parent']);
    } finally {
      session.close();
    }
  });

  it('HTTP MCP 不跟随重定向：认证头与请求体不带到其他地址', async () => {
    let redirected = 0;
    const target = http.createServer((_req, res) => { redirected += 1; res.end('{}'); });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    const redirector = http.createServer((_req, res) => {
      res.writeHead(307, { location: `http://127.0.0.1:${(target.address() as AddressInfo).port}/mcp` });
      res.end();
    });
    await new Promise<void>((resolve) => redirector.listen(0, '127.0.0.1', resolve));
    try {
      const session = await openMcpSession({
        type: 'http', url: `http://127.0.0.1:${(redirector.address() as AddressInfo).port}/mcp`,
        headers: { authorization: 'Bearer test-only' },
      });
      try {
        await expect(session.listTools()).rejects.toThrow();
      } finally {
        session.close();
      }
      expect(redirected).toBe(0);
    } finally {
      redirector.close();
      target.close();
    }
  });

  it('expandEnv 仅展开白名单前缀，HTTP MCP 拒绝明文远端与超大响应，scrubDashboardEnv 剥离敏感变量', async () => {
    const fakeEnv = {
      WORKBUDDY_TOKEN: 'wb-ok',
      AGENTDASH_QUOTA_A: 'q-ok',
      OTHER_VENDOR_ENV: 'not-allowed',
      ZCODE_CREDENTIAL_SECRET: 'zcode-stub',
      PATH: '/usr/bin',
    };
    expect(expandEnv('Bearer ${WORKBUDDY_TOKEN} ${AGENTDASH_QUOTA_A} ${OTHER_VENDOR_ENV}', fakeEnv))
      .toBe('Bearer wb-ok q-ok ');
    expect(scrubDashboardEnv(fakeEnv)).toEqual({ OTHER_VENDOR_ENV: 'not-allowed', PATH: '/usr/bin' });
    expect(isSafeMcpHttpUrl('https://example.com/mcp')).toBe(true);
    expect(isSafeMcpHttpUrl('http://127.0.0.1:9999/mcp')).toBe(true);
    expect(isSafeMcpHttpUrl('http://example.com/mcp')).toBe(false);
    expect(isSafeMcpHttpUrl('https://169.254.169.254/latest')).toBe(false);
    await expect(openMcpSession({ type: 'http', url: 'http://example.com/mcp' })).rejects.toThrow();

    const oversized = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { pad: 'x'.repeat(600 * 1024) } }));
    });
    await new Promise<void>((resolve) => oversized.listen(0, '127.0.0.1', resolve));
    try {
      const session = await openMcpSession({ type: 'http', url: `http://127.0.0.1:${(oversized.address() as AddressInfo).port}/mcp` });
      await expect(session.listTools()).rejects.toThrow('大小限制');
    } finally {
      oversized.close();
    }

    expect(redactMcpServers({
      a: { command: ['node', 'x.js'], env: { WORKBUDDY_TOKEN: '${WORKBUDDY_TOKEN}', LITERAL: 'plain-value' } },
    })).toEqual({
      a: { command: ['node', 'x.js'], env: { WORKBUDDY_TOKEN: '${WORKBUDDY_TOKEN}', LITERAL: '[REDACTED]' } },
    });
  });
});

describe('WorkBuddy 官方积分直连', () => {
  /** 两个官方接口共用同一个应答；签到接口与用例无关，固定回成功 */
  const stubOfficial = (status: number, summary: unknown) => vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    new Response(JSON.stringify(String(url).endsWith('get-user-resource-summary') ? summary : { code: 0 }), { status })));
  const read = () => createCreditsProvider('workbuddy', { servers: () => ({}), config: () => ({}) }, {},
    { workbuddyDb: join(tmp, 'none.db') }).read(new AbortController().signal);

  it('套餐总量为 0 时不显示成 0%：只报累计已用，不推断上限', async () => {
    vi.stubEnv('WORKBUDDY_TOKEN', ['stub', 'credential'].join('-'));
    stubOfficial(200, { data: { Packages: [{ PackageCode: 'p', CycleUsedCapacity: 12, CycleTotalCapacity: 0 }], TotalCredits: 0 } });
    const snapshot = await read();
    expect(snapshot.health).toBe('ok');
    expect(snapshot.primary).toMatchObject({ kind: 'absolute', value: 12, threshold: null });
  });

  it('登录态失效（401/403）→ auth-required，不与网络不可达混为一谈', async () => {
    vi.stubEnv('WORKBUDDY_TOKEN', ['stub', 'credential'].join('-'));
    stubOfficial(401, {});
    const snapshot = await read();
    expect(snapshot.health).toBe('auth-required');
    expect(snapshot.hasReading).toBe(false);
    expect(snapshot.degraded).toContain('登录态已失效');
  });

  it('已绑定 MCP 但调用失败且宿主存在 WorkBuddy 凭据时，自动回退官方直连读数', async () => {
    vi.stubEnv('WORKBUDDY_TOKEN', ['stub', 'credential'].join('-'));
    stubOfficial(200, { data: { Packages: [{ PackageCode: 'p', CycleUsedCapacity: 200, CycleTotalCapacity: 1000 }], TotalCredits: 800 } });
    const provider = createCreditsProvider('workbuddy', {
      servers: () => ({ credits: { command: [process.execPath, '-e', 'process.exit(1)'] } }),
      config: () => ({ workbuddy: { server: 'credits', tool: 'workbuddy_credits' } }),
    }, {}, { workbuddyDb: join(tmp, 'none.db') });
    const snapshot = await provider.read(new AbortController().signal);
    expect(snapshot.health).toBe('ok');
    expect(snapshot.primary).toMatchObject({ kind: 'ratio', remaining: 800, limit: 1000, unit: 'point' });
  });
});

describe('Windows 上的 npx 启动方式', () => {
  it.skipIf(process.platform !== 'win32')('设置页示例的 cmd /d /c npx 形式可以启动（不经 shell 选项）', async () => {
    const dir = mkdtempSync(join(tmp, 'shim-'));
    // 伪造的 npx shim：转发给 node 运行与上面相同的回显服务，不联网
    writeFileSync(join(dir, 'server.cjs'), ECHO_SCRIPT);
    writeFileSync(join(dir, 'npx.cmd'), `@"${process.execPath}" "%~dp0server.cjs"\r\n`);
    // PATH 放在系统目录之前，保证解析到伪造的 shim；其余变量保持原样
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'));
    const session = await openMcpSession({ command: ['cmd', '/d', '/c', 'npx', '-y', '@you/credits-mcp'] },
      { env: { ...env, PATH: `${dir};${process.env.PATH ?? process.env.Path ?? ''}` } });
    try {
      expect((await session.listTools()).map((tool) => tool.name)).toEqual(['get_credits']);
    } finally {
      session.close();
    }
  });
});
