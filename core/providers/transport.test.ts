import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryFetch } from './transport.js';
afterEach(()=>vi.unstubAllGlobals());
describe('query transport',()=>{
  it('retries 5xx once, never auth failures',async()=>{
    const fetcher=vi.fn().mockResolvedValueOnce(new Response('{}',{status:503})).mockResolvedValueOnce(new Response('{"ok":true}'));
    vi.stubGlobal('fetch',fetcher);
    expect(await (await queryFetch('https://example.com/retry')).json()).toEqual({ok:true});
    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockReset().mockResolvedValue(new Response('{}',{status:401}));
    expect((await queryFetch('https://example.com/auth')).status).toBe(401);expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('merges reads but isolates caller cancellation',async()=>{
    let complete!: (r:Response)=>void;
    const fetcher=vi.fn(()=>new Promise<Response>(resolve=>{complete=resolve;}));vi.stubGlobal('fetch',fetcher);
    const abort=new AbortController();
    const first=queryFetch('https://example.com/shared',{signal:abort.signal});
    const second=queryFetch('https://example.com/shared');
    abort.abort();await expect(first).rejects.toThrow();complete(new Response('{}'));
    expect((await second).ok).toBe(true);expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('honors server rate limits on another refresh',async()=>{
    const fetcher=vi.fn().mockResolvedValue(new Response('{}',{status:429,headers:{'retry-after':'60'}}));vi.stubGlobal('fetch',fetcher);
    await queryFetch('https://example.com/limited');await queryFetch('https://example.com/limited');expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
