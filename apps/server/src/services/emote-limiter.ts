export class EmoteBurstLimiter {
  private readonly buckets = new Map<
    string,
    { tokens: number; lastRefillMs: number }
  >();

  constructor(
    private readonly capacity = 5,
    private readonly windowMs = 3000,
  ) {}

  consume(userId: string, nowMs = Date.now()): boolean {
    const refillRatePerMs = this.capacity / this.windowMs;
    const existing = this.buckets.get(userId);
    if (!existing) {
      this.buckets.set(userId, {
        tokens: this.capacity - 1,
        lastRefillMs: nowMs,
      });
      return true;
    }

    const elapsed = Math.max(0, nowMs - existing.lastRefillMs);
    const replenished = Math.min(
      this.capacity,
      existing.tokens + elapsed * refillRatePerMs,
    );
    if (replenished < 1) {
      existing.tokens = replenished;
      existing.lastRefillMs = nowMs;
      return false;
    }

    existing.tokens = replenished - 1;
    existing.lastRefillMs = nowMs;
    return true;
  }

  clear(userId: string): void {
    this.buckets.delete(userId);
  }
}
