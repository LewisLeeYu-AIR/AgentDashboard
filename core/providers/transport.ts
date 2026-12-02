import { createHash } from 'node:crypto';

// 仅进程内存保存按账户隔离的请求键，不持久化凭据摘要。
const inflight = new Map<string, Promise<Response>>();
const limitedUntil = new Map<string, number>();
async function observe(pending: Promise<Response>, signal?: AbortSignal | null): Promise<Response> {
  signal?.throwIfAborted();
  if (!signal) return (await pending).clone();
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([pending.then(r => r.clone()), new Promise<never>((_, reject) => {
      abort = () => reject(new Error('查询已取消'));
      signal.addEventListener('abort', abort, { once: true });
    })]);
  } finally { if (abort) signal.removeEventListener('abort', abort); }
}
export async function queryFetch(url: string, init: RequestInit = {}, maxBytes?: number): Promise<Response> {
  init.signal?.throwIfAborted();
  const key = createHash('sha256').update(JSON.stringify([url, init.method, init.headers, init.body, maxBytes])).digest('hex');
  if ((limitedUntil.get(key) ?? 0) > Date.now()) return new Response(null, { status: 429 });
  const existing = inflight.get(key);
  if (existing) return observe(existing, init.signal);
  const operation = (async () => {
    const budget = AbortSignal.timeout(12_000);
    for (let attempt = 0; ; attempt++) {
      budget.throwIfAborted();
      try {
        const response = await fetch(url, { ...init, redirect: 'error',
          signal: AbortSignal.any([budget, AbortSignal.timeout(5000)]) });
        // 消费响应体也必须在请求预算内完成。
        const body = maxBytes === undefined ? await response.arrayBuffer() : await readBoundedBody(response, maxBytes);
        const buffered = new Response(body?.byteLength ? body : null, { status: response.status, headers: response.headers });
        if (response.status === 429) {
          const raw = response.headers.get('retry-after');
          const delay = raw && /^\d+$/.test(raw) ? Number(raw) * 1000 : raw ? Date.parse(raw) - Date.now() : 60_000;
          limitedUntil.set(key, Date.now() + Math.max(1000, Number.isFinite(delay) ? delay : 60_000));
        }
        if (response.status < 500 || attempt === 1) return buffered;
      } catch {
        if (budget.aborted || attempt === 1) throw new Error('查询超时或网络不可达');
      }
    }
  })();
  inflight.set(key, operation);
  void operation.finally(() => inflight.delete(key)).catch(() => {});
  return observe(operation, init.signal);
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<ArrayBuffer | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new Error('响应体超出限制');
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes.buffer;
  } finally { reader.releaseLock(); }
}
