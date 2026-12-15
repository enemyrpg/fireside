import { describe, expect, it } from 'vitest';
import { parseGp } from './gp-input';

const MAX = 2_147_483_647;
const parse = (text: string) => parseGp(text, MAX);

describe('parseGp', () => {
  it('reads plain numbers, separators and K, M and B', () => {
    expect(
      ['1500000', '1,500,000', '1.5m', '1.5M', '500k', ' 2b ', '1 000 000'].map(parse),
    ).toEqual([1_500_000, 1_500_000, 1_500_000, 1_500_000, 500_000, 2_000_000_000, 1_000_000]);
  });

  it('refuses what is no amount, nothing and too much', () => {
    expect(['', 'abc', '0', '-5', '1.5x', '3b', '1e6', 'm'].map(parse)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});
