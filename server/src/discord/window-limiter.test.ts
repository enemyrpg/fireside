import { describe, expect, it } from 'vitest';
import { WindowLimiter } from './window-limiter.js';

describe('WindowLimiter', () => {
  it('allows max uses per key in the window, then says how long to wait', () => {
    let now = Date.parse('2026-12-15T12:00:00.000Z');
    const limiter = new WindowLimiter(3, 60 * 60 * 1000, () => new Date(now));
    for (let i = 0; i < 3; i += 1) {
      expect(limiter.waitSeconds('a')).toBe(0);
      limiter.record('a');
    }
    expect(limiter.waitSeconds('a')).toBe(3600);
    // Asking records nothing, and another key isn't held up.
    expect(limiter.waitSeconds('a')).toBe(3600);
    expect(limiter.waitSeconds('b')).toBe(0);
    now += 30 * 60 * 1000;
    expect(limiter.waitSeconds('a')).toBe(1800);
    // The uses leave the window.
    now += 30 * 60 * 1000 + 1;
    expect(limiter.waitSeconds('a')).toBe(0);
  });
});
