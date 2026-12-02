// 每 provider 独立失败退避（docs/02 §6）：1 → 2 → 5 → 15 分钟，封顶 15，任一次成功即复位。
// 退避只影响 GET 轮询；手动刷新（POST /api/refresh）不受限制。
const STEPS_MS: readonly number[] = [60_000, 2 * 60_000, 5 * 60_000, 15 * 60_000];

export class ProviderBackoff {
  private failures = 0;
  private until = 0;

  constructor(private readonly now: () => number = Date.now) {}

  recordFailure(): void {
    const step = STEPS_MS[Math.min(this.failures, STEPS_MS.length - 1)] ?? STEPS_MS[STEPS_MS.length - 1]!;
    this.failures += 1;
    this.until = this.now() + step;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.until = 0;
  }

  isBlocked(): boolean {
    return this.now() < this.until;
  }

  /** 距离解除退避还有多久（ms），未退避为 0 */
  blockedFor(): number {
    return Math.max(0, this.until - this.now());
  }
}

export class BackoffRegistry {
  private readonly map = new Map<string, ProviderBackoff>();

  constructor(private readonly now: () => number = Date.now) {}

  get(id: string): ProviderBackoff {
    let b = this.map.get(id);
    if (!b) {
      b = new ProviderBackoff(this.now);
      this.map.set(id, b);
    }
    return b;
  }

  recordFailure(id: string): void {
    this.get(id).recordFailure();
  }

  recordSuccess(id: string): void {
    this.get(id).recordSuccess();
  }

  isBlocked(id: string): boolean {
    return this.get(id).isBlocked();
  }

  /** 全部 provider 都在退避中（load 决策用：直接复用 last-known） */
  allBlocked(ids: readonly string[]): boolean {
    return ids.length > 0 && ids.every((id) => this.isBlocked(id));
  }
}
