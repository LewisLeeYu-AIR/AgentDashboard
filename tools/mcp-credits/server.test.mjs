import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
describe('WorkBuddy MCP CLI', () => {
  it('uses official remaining and removes Qoder exports', () => {
    const url = pathToFileURL(resolve('tools/mcp-credits/server.mjs')).href;
    const code = `const m=await import(${JSON.stringify(url)});console.log(JSON.stringify({removed:!m.fetchQoder&&!m.normalizeQoder,value:m.normalizeWorkbuddy({data:{TotalCredits:250,Packages:[{CycleTotalCapacity:300,CycleUsedCapacity:100,CycleRemainCapacity:200}]}})}));`;
    const result=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8'}));
    expect(result.removed).toBe(true);
    expect(result.value).toMatchObject({used:100,total:300,remaining:250});
  });

  it('keeps credit readings when the daily reward query fails', () => {
    const url = pathToFileURL(resolve('tools/mcp-credits/server.mjs')).href;
    const code = `
      const { fetchWorkbuddy } = await import(${JSON.stringify(url)});
      const paths = [];
      let failure = false;
      globalThis.fetch = async (url) => {
        const path = new URL(url).pathname;
        paths.push(path);
        if (path.endsWith('checkin-activity-status')) return failure ? new Response(null, { status: 503 })
          : Response.json({ code: 0, data: { active: true, today_checked_in: false, daily_credit: 100 } });
        return Response.json({ data: { TotalCredits: 250, Packages: [{ CycleTotalCapacity: 300, CycleUsedCapacity: 100 }] } });
      };
      const success = await fetchWorkbuddy();
      failure = true;
      const failed = await fetchWorkbuddy();
      console.log(JSON.stringify({ success, failed, paths }));
    `;
    const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], {
      encoding: 'utf8', env: { ...process.env, WORKBUDDY_TOKEN: 'test-token', WORKBUDDY_BASE: 'https://example.test' },
    }));
    expect(result.success.dailyReward).toEqual({ amount: 100, claimed: false });
    expect(result.failed).toMatchObject({ used: 100, remaining: 250 });
    expect(result.failed.dailyReward).toBeUndefined();
    expect(new Set(result.paths)).toEqual(new Set(['/billing/meter/get-user-resource-summary', '/v2/billing/meter/checkin-activity-status']));
  });
});
