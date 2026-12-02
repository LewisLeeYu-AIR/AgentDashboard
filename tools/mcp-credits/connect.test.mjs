import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const tmp = mkdtempSync(join(tmpdir(), 'agentdash-connect-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const moduleUrl = pathToFileURL(resolve('tools/mcp-credits/connect.mjs')).href;

function runInNode(snippet) {
  const code = `const m = await import(${JSON.stringify(moduleUrl)});\n${snippet}`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' }));
}

describe('tools/mcp-credits/connect.mjs', () => {
  it('resolveDataDir 优先 AGENTDASH_DATA_DIR，否则回落 APPDATA/AgentDashboard', () => {
    const custom = join(tmp, 'custom');
    const roaming = join(tmp, 'roaming');
    const res = runInNode(`console.log(JSON.stringify({
      custom: m.resolveDataDir({ AGENTDASH_DATA_DIR: ${JSON.stringify(custom)} }),
      fallback: m.resolveDataDir({ APPDATA: ${JSON.stringify(roaming)} }),
    }));`);
    expect(res.custom).toBe(resolve(custom));
    expect(res.fallback).toBe(resolve(roaming, 'AgentDashboard'));
  });

  it('mergeCreditsMcp 保留既有 MCP 服务并显式写入 WORKBUDDY_* 环境变量透传', () => {
    const merged = runInNode(`console.log(JSON.stringify(m.mergeCreditsMcp(
      { mcpServers: { other: { command: ['node', 'other.js'] } } },
      '/path/to/server.mjs',
      'node',
    )));`);
    expect(merged).toEqual({
      mcpServers: {
        other: { command: ['node', 'other.js'] },
        credits: {
          command: ['node', '/path/to/server.mjs'],
          env: {
            WORKBUDDY_COOKIE: '${WORKBUDDY_COOKIE}',
            WORKBUDDY_TOKEN: '${WORKBUDDY_TOKEN}',
          },
        },
      },
    });
  });

  it('writeCreditsMcpFile 原子创建与合并，遇到损坏 JSON 时拒绝覆盖', () => {
    const mcpPath = join(tmp, 'nested', 'mcp.json');
    const brokenPath = join(tmp, 'broken.json');
    writeFileSync(brokenPath, '{ broken json');

    runInNode(`m.writeCreditsMcpFile(${JSON.stringify(mcpPath)}, '/a/server.mjs', 'node'); console.log('true');`);
    const first = JSON.parse(readFileSync(mcpPath, 'utf8'));
    expect(first.mcpServers.credits.env.WORKBUDDY_TOKEN).toBe('${WORKBUDDY_TOKEN}');

    writeFileSync(mcpPath, JSON.stringify({ mcpServers: { keep: { type: 'http', url: 'https://example.com/mcp' } } }));
    runInNode(`m.writeCreditsMcpFile(${JSON.stringify(mcpPath)}, '/b/server.mjs', 'node'); console.log('true');`);
    const second = JSON.parse(readFileSync(mcpPath, 'utf8'));
    expect(Object.keys(second.mcpServers).sort()).toEqual(['credits', 'keep']);

    const err = runInNode(`try { m.writeCreditsMcpFile(${JSON.stringify(brokenPath)}, '/b/server.mjs', 'node'); console.log('null'); } catch (e) { console.log(JSON.stringify(e.message)); }`);
    expect(err).toContain('不是合法 JSON');
  });

  it('parseConnectArgs 校验 --workbuddy 正数阈值与开关参数', () => {
    const res = runInNode(`
      let errZero = null, errNaN = null;
      try { m.parseConnectArgs(['--workbuddy', '0']); } catch (e) { errZero = e.message; }
      try { m.parseConnectArgs(['--workbuddy', 'abc']); } catch (e) { errNaN = e.message; }
      console.log(JSON.stringify({
        ok: m.parseConnectArgs(['--workbuddy', '300', '--period', 'week', '--disable-fallback']),
        empty: m.parseConnectArgs([]),
        errZero,
        errNaN,
      }));
    `);
    expect(res.ok).toEqual({ disableFallback: true, threshold: { value: 300, period: 'week' } });
    expect(res.empty).toEqual({ disableFallback: false, threshold: null });
    expect(res.errZero).toContain('正数');
    expect(res.errNaN).toContain('正数');
  });
});
