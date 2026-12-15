import { systemClock, type Clock } from '../auth/api-keys.js';

/**
 * At most `max` uses per key in a sliding window, e.g. 3 join links an hour
 * per Discord user. In memory, so a restart forgets it. Old uses are dropped
 * on every call, so it only holds keys used within the window.
 */
export class WindowLimiter {
  private readonly uses = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: Clock = systemClock,
  ) {}

  /** Seconds until `key` may be used again, or `0` now. Records nothing. */
  waitSeconds(key: string): number {
    const at = this.prune();
    const times = this.uses.get(key) ?? [];
    const [oldest] = times;
    if (times.length < this.max || oldest === undefined) return 0;
    return Math.max(1, Math.ceil((oldest + this.windowMs - at) / 1000));
  }

  /** Records a use of `key`. */
  record(key: string): void {
    const at = this.prune();
    this.uses.set(key, [...(this.uses.get(key) ?? []), at]);
  }

  private prune(): number {
    const at = this.now().getTime();
    for (const [key, times] of this.uses) {
      const kept = times.filter((time) => time > at - this.windowMs);
      if (kept.length === 0) this.uses.delete(key);
      else this.uses.set(key, kept);
    }
    return at;
  }
}
