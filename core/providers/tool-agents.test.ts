import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createToolProviders, readDshUsage } from './tool-agents.js';
import { DatabaseSync } from 'node:sqlite';
const dirs: string[] = [];
const temp = () => { const d=mkdtempSync(join(tmpdir(),'tool-agents-')); dirs.push(d); return d; };
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); dirs.splice(0).forEach(d=>rmSync(d,{recursive:true,force:true})); });
describe('tool dashboards', () => {
  it('prefers an explicit custom provider key over an earlier environment fallback', async () => {
    const dsh=temp(),hermes=temp();
    vi.stubEnv('HERMES_TEST_DEEPSEEK_KEY', 'expired-env-key');
    writeFileSync(join(hermes,'auth.json'),JSON.stringify({credential_pool:{deepseek:[{base_url:'https://api.deepseek.com/v1',source:'env:HERMES_TEST_DEEPSEEK_KEY'}]}}));
    writeFileSync(join(hermes,'config.yaml'),'custom_providers:\n- name: ds\n  base_url: https://api.deepseek.com\n  api_key: valid-config-key\n');
    const fetcher=vi.fn().mockImplementation(async (_url, init) => new Response(JSON.stringify({balance_infos:[{currency:'CNY',total_balance:'12'}]}),{status:init.headers.Authorization === 'Bearer valid-config-key' ? 200 : 401}));
    vi.stubGlobal('fetch',fetcher);
    const result=await createToolProviders({dsh,hermes}).find(p=>p.id.startsWith('hermes:'))!.read(new AbortController().signal);
    expect(result.health).toBe('ok');
    expect(fetcher.mock.calls[0][1].headers.Authorization).toBe('Bearer valid-config-key');
    expect(JSON.stringify(result)).not.toContain('valid-config-key');
  });
  it('keeps environment fallback when the custom key is empty', async () => {
    const dsh=temp(),hermes=temp();
    vi.stubEnv('HERMES_TEST_DEEPSEEK_KEY', 'environment-key');
    writeFileSync(join(hermes,'auth.json'),JSON.stringify({credential_pool:{deepseek:[{base_url:'https://api.deepseek.com/v1',source:'env:HERMES_TEST_DEEPSEEK_KEY'}]}}));
    writeFileSync(join(hermes,'config.yaml'),'custom_providers:\n- name: ds\n  base_url: https://api.deepseek.com\n  api_key: ""\n');
    const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({balance_infos:[{currency:'CNY',total_balance:'1'}]}),{status:200}));vi.stubGlobal('fetch',fetcher);
    await createToolProviders({dsh,hermes}).find(p=>p.id.startsWith('hermes:'))!.read(new AbortController().signal);
    expect(fetcher.mock.calls[0][1].headers.Authorization).toBe('Bearer environment-key');
  });
  it.each([
    ['https://api.deepseek.com/v1', 'https://api.deepseek.com/user/balance', {balance_infos:[{currency:'CNY',total_balance:'12.50'}]}, 12.5],
    ['https://api.xiaomimimo.com/v1', 'https://api.xiaomimimo.com/v1/platform/balance', {balance_infos:[{currency:'CNY',total_available:'20.50',frozen_balance:'1.50'}]}, 19],
  ])('queries the official account for %s using the matching custom credential', async (base, url, body, value) => {
    const dsh=temp(),hermes=temp();
    writeFileSync(join(hermes,'auth.json'),JSON.stringify({credential_pool:{custom:[{base_url:base,source:'config:local'}]}}));
    writeFileSync(join(hermes,'config.yaml'),`custom_providers:\n- name: local\n  base_url: ${base}\n  api_key: test-secret\n`);
    const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify(body),{status:200})); vi.stubGlobal('fetch',fetcher);
    const result=await createToolProviders({dsh,hermes}).find(p=>p.id.startsWith('hermes:'))!.read(new AbortController().signal);
    expect(fetcher.mock.calls[0][0]).toBe(url);
    expect(fetcher.mock.calls[0][1].headers.Authorization).toBe('Bearer test-secret');
    expect(result.primary).toMatchObject({kind:'absolute',value,unit:'cny'});
    expect(result.health).toBe('ok'); expect(JSON.stringify(result)).not.toContain('test-secret');
  });
  it('reads MiMo plan credits and UTC period from the official endpoint', async () => {
    const dsh=temp(),hermes=temp();
    writeFileSync(join(hermes,'config.yaml'),'custom_providers:\n- name: mi\n  base_url: https://token-plan-cn.xiaomimimo.com/v1\n  api_key: tp-test\n');
    const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({quota:{total_credits:100,remaining_credits:30},period:{start_at:'2026-11-01 00:00:00',end_at:'2026-12-01 00:00:00'}}),{status:200}));vi.stubGlobal('fetch',fetcher);
    const result=await createToolProviders({dsh,hermes}).find(p=>p.id.startsWith('hermes:'))!.read(new AbortController().signal);
    expect(fetcher.mock.calls[0][0]).toBe('https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan');
    expect(result.primary).toMatchObject({kind:'ratio',ratio:0.3,remaining:30,limit:100,unit:'point',resetsAt:'2026-12-01T00:00:00.000Z'});
  });
  it('does not send credentials to an unrecognized endpoint and reports rejected authentication', async () => {
    const dsh=temp(),hermes=temp();
    writeFileSync(join(hermes,'config.yaml'),'custom_providers:\n- name: mi\n  base_url: https://api.xiaomimimo.com.evil.example/v1\n  api_key: secret\n');
    const fetcher=vi.fn().mockResolvedValue(new Response(null,{status:401}));vi.stubGlobal('fetch',fetcher);
    await createToolProviders({dsh,hermes}).find(p=>p.id.startsWith('hermes:'))!.read(new AbortController().signal);
    expect(fetcher).not.toHaveBeenCalled();
    writeFileSync(join(hermes,'config.yaml'),'custom_providers:\n- name: mi\n  base_url: https://api.xiaomimimo.com/v1\n  api_key: secret\n');
    const result=await createToolProviders({dsh,hermes}).find(p=>p.id.startsWith('hermes:'))!.read(new AbortController().signal);
    expect(result.health).toBe('auth-required'); expect(JSON.stringify(result)).not.toContain('secret');
  });
  it('reads the Hermes native schema with provider and endpoint isolation', async () => {
    const dsh=temp(),hermes=temp();
    writeFileSync(join(hermes,'config.yaml'),'model: {provider: unknown, base_url: "https://example.com"}\n');
    const db=new DatabaseSync(join(hermes,'state.db'));
    db.exec('CREATE TABLE sessions (billing_provider TEXT,billing_base_url TEXT,input_tokens INTEGER,output_tokens INTEGER,started_at REAL)');
    const insert=db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?)');
    insert.run('unknown','https://example.com',10,20,Date.now()/1000);
    insert.run('unknown','https://other.example.com',1000,2000,Date.now()/1000);db.close();
    const provider=createToolProviders({dsh,hermes}).find(p=>p.id.startsWith('hermes:'))!;
    const result=await provider.read(new AbortController().signal,{tokenCounterPeriod:'day'});
    expect(result.burn?.value).toBe(30);expect(result.health).toBe('ok');
    expect(result.hasReading).toBeUndefined(); // 本机用量是真实读数，不保留占位标记
  });
  it('deduplicates profiles and keeps stable IDs on credential rotation', () => {
    const dsh=temp(),hermes=temp();
    for(const profile of ['web','desktop']) {
      mkdirSync(join(dsh,'profiles',profile),{recursive:true});
      writeFileSync(join(dsh,'profiles',profile,'cordis.patch.yml'),'- id: llm-pi-ai\n  config:\n    providers:\n      ds: {baseURL: "https://api.deepseek.com", apiKeyEnv: KEY}\n');
    }
    writeFileSync(join(dsh,'.credentials.yaml'),'refs: {KEY: old}\n');
    const before=createToolProviders({dsh,hermes});
    writeFileSync(join(dsh,'.credentials.yaml'),'refs: {KEY: new}\n');
    const after=createToolProviders({dsh,hermes});
    expect(before.map(p=>p.id)).toEqual(after.map(p=>p.id));
    expect(before[0].cacheScope).not.toBe(after[0].cacheScope);
    expect(before).toHaveLength(2);
  });
  it('reads highest log version, deduplicates events, retains complete zstd frames', () => {
    const dsh=temp(), dir=join(dsh,'sessions','project','session'); mkdirSync(dir,{recursive:true});
    const row=(n:number) => JSON.stringify({type:'assistant/message',time:Date.now(),data:{message:{id:'id',source:{provider:'ds'}},usage:{totalTokens:n}}})+'\n';
    writeFileSync(join(dir,'session.v1.jsonl'),row(1000));
    writeFileSync(join(dir,'session.v2.jsonl.zstd'),Buffer.concat([zstdCompressSync(row(10)),zstdCompressSync(row(20)),Buffer.from([0x28,0xb5,0x2f,0xfd,0])]));
    expect(readDshUsage(dsh,'ds',0)?.value).toBe(20);
    expect(readDshUsage(dsh,'other',0)).toBeNull();
  });
  it('aggregates more rows than the spread limit without throwing', () => {
    const dsh=temp(), dir=join(dsh,'sessions','project','session'); mkdirSync(dir,{recursive:true});
    const line=(i:number) => JSON.stringify({type:'assistant/message',time:Date.now(),data:{message:{id:`id-${i}`,source:{provider:'ds'}},usage:{totalTokens:1}}})+'\n';
    const count=130000; // 超过 Math.max(...rows) 的实参个数上限（约 12 万）
    writeFileSync(join(dir,'session.v1.jsonl'),Array.from({length:count},(_,i)=>line(i)).join(''));
    expect(readDshUsage(dsh,'ds',0)?.value).toBe(count);
  });
  it('rejects foreign OAuth issuers without sending credentials', async () => {
    const dsh=temp(),hermes=temp();
    writeFileSync(join(dsh,'.credentials.yaml'),'records:\n  deepseek-account-platform/default:\n    kind: grant\n    payload: {token: secret, issuer: "https://example.com"}\n');
    const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
    const result=await createToolProviders({dsh,hermes})[0].read(new AbortController().signal);
    expect(result.health).toBe('no-data');expect(fetcher).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('secret');
  });
  it('reads Hermes providers from auth.json credential pool instead of showing 未配置', async () => {
    const dsh=temp(),hermes=temp();
    writeFileSync(join(hermes,'auth.json'), JSON.stringify({
      version:1, providers:{},
      credential_pool:{ deepseek:[{ id:'a', label:'DeepSeek', auth_type:'api_key', base_url:'https://api.deepseek.com' }] },
    }));
    const providers=createToolProviders({dsh,hermes}).filter(p=>p.id.startsWith('hermes:'));
    expect(providers).toHaveLength(1);
    const result=await providers[0].read(new AbortController().signal,{tokenCounterPeriod:'week'});
    expect(result.name).toBe('Hermes · DeepSeek');
    expect(result.providerName).toBe('DeepSeek');
    expect(result.burn).toBeNull();
    expect(result.burnNote).toContain('本机暂无可归属');
    // 没有任何读数：占位标记必须在，渲染端据此隐藏占位的 0
    expect(result.hasReading).toBe(false);
  });
  it('prefers session_model_usage and keeps provider/endpoint isolation', async () => {
    const dsh=temp(),hermes=temp();
    writeFileSync(join(hermes,'config.yaml'),'model: {provider: deepseek, base_url: "https://api.deepseek.com"}\n');
    const db=new DatabaseSync(join(hermes,'state.db'));
    db.exec('CREATE TABLE sessions (billing_provider TEXT,billing_base_url TEXT,input_tokens INTEGER,output_tokens INTEGER,started_at REAL);'
      +'CREATE TABLE session_model_usage (billing_provider TEXT,billing_base_url TEXT,input_tokens INTEGER,output_tokens INTEGER,last_seen REAL);');
    const now=Date.now()/1000;
    db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?)').run('deepseek','https://api.deepseek.com',10,20,now);
    db.prepare('INSERT INTO session_model_usage VALUES (?,?,?,?,?)').run('deepseek','https://api.deepseek.com',100,200,now);
    db.prepare('INSERT INTO session_model_usage VALUES (?,?,?,?,?)').run('deepseek','https://other.example.com',1000,2000,now);
    db.close();
    const provider=createToolProviders({dsh,hermes}).find(p=>p.id.startsWith('hermes:'))!;
    const result=await provider.read(new AbortController().signal,{tokenCounterPeriod:'day'});
    expect(result.burn?.value).toBe(300);
  });
  it('reports storage_unavailable when state.db cannot be read', async () => {
    const dsh=temp(),hermes=temp();
    writeFileSync(join(hermes,'config.yaml'),'model: {provider: deepseek, base_url: "https://api.deepseek.com"}\n');
    writeFileSync(join(hermes,'state.db'),'not a sqlite database');
    const provider=createToolProviders({dsh,hermes}).find(p=>p.id.startsWith('hermes:'))!;
    const result=await provider.read(new AbortController().signal,{tokenCounterPeriod:'day'});
    expect(result.health).toBe('no-data');
    expect(result.burn).toBeNull();
    expect(result.degraded).toContain('storage_unavailable');
    expect(result.burnNote).toContain('storage_unavailable');
  });
  it('flags a state.db without billing columns as unsupported', async () => {
    const dsh=temp(),hermes=temp();
    writeFileSync(join(hermes,'config.yaml'),'model: {provider: deepseek, base_url: "https://api.deepseek.com"}\n');
    const db=new DatabaseSync(join(hermes,'state.db'));
    db.exec('CREATE TABLE sessions (id TEXT);');db.close();
    const provider=createToolProviders({dsh,hermes}).find(p=>p.id.startsWith('hermes:'))!;
    const result=await provider.read(new AbortController().signal,{tokenCounterPeriod:'day'});
    expect(result.burn).toBeNull();
    expect(result.burnNote).toContain('缺少用量字段');
  });
  it('merges credential pool, custom_providers and model that share one endpoint', () => {
    const dsh=temp(),hermes=temp();
    const mimo='https://api.xiaomimimo.com/v1';
    writeFileSync(join(hermes,'auth.json'), JSON.stringify({ credential_pool: {
      deepseek:[{ label:'DEEPSEEK_API_KEY', base_url:'https://api.deepseek.com/v1' }],
      xiaomi:[{ label:'XIAOMI_API_KEY', base_url:mimo }],
      'custom:mi':[{ label:'mi', base_url:mimo }],
    } }));
    writeFileSync(join(hermes,'config.yaml'),
      `custom_providers:\n- name: mi\n  base_url: ${mimo}\nmodel:\n  provider: custom\n  default: mimo-v2.6-pro\n  base_url: ${mimo}\n`);
    const ids=createToolProviders({dsh,hermes}).filter(p=>p.id.startsWith('hermes:'));
    expect(ids).toHaveLength(2);
    expect(new Set(ids.map(p=>p.label))).toEqual(new Set(['Hermes · DeepSeek','Hermes · Xiaomi']));
  });
  it('merges DeepSeek root and v1 endpoint aliases and preserves the available credential', async () => {
    const dsh=temp(),hermes=temp();
    writeFileSync(join(hermes,'auth.json'),JSON.stringify({credential_pool:{deepseek:[{base_url:'https://api.deepseek.com/v1'}]}}));
    writeFileSync(join(hermes,'config.yaml'),'custom_providers:\n- name: ds\n  base_url: https://api.deepseek.com\n  api_key: test-secret\n');
    const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({balance_infos:[{currency:'CNY',total_balance:'1'}]}),{status:200}));vi.stubGlobal('fetch',fetcher);
    const providers=createToolProviders({dsh,hermes}).filter(p=>p.id.startsWith('hermes:'));
    expect(providers).toHaveLength(1);
    expect((await providers[0].read(new AbortController().signal)).health).toBe('ok');
    expect(fetcher.mock.calls[0][1].headers.Authorization).toBe('Bearer test-secret');
  });
});
