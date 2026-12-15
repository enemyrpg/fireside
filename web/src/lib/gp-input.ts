/**
 * A GP amount as typed: `1500000`, `1,500,000`, `1.5m`, `500k`, `2b`.
 * `undefined` when it isn't a whole number of coins from 1 up to `max`.
 */
export function parseGp(text: string, max: number): number | undefined {
  const match = /^(\d+(?:\.\d+)?)\s*([kmb]?)$/i.exec(text.trim().replace(/[,\s_](?=\d)/g, ''));
  if (!match) return undefined;
  const [, digits = '', unit = ''] = match;
  const scale = { '': 1, k: 1e3, m: 1e6, b: 1e9 }[unit.toLowerCase()] ?? 1;
  const value = Math.round(Number(digits) * scale);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) return undefined;
  return value;
}
