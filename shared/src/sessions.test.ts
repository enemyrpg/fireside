import { describe, expect, it } from 'vitest';
import { continuesHop, HOP_MERGE_MS, isOnline, ONLINE_LIMIT_MS } from './sessions.js';

describe('continuesHop', () => {
  const hop = { accountId: 1, endReason: 'hop', endedAt: '2026-11-08T20:00:00.000Z' };
  const at = (ms: number) => new Date(Date.parse(hop.endedAt) + ms).toISOString();

  it('joins the same account’s next session under 2 minutes after a hop', () => {
    expect(HOP_MERGE_MS).toBe(120_000);
    expect(continuesHop(hop, { accountId: 1, startedAt: at(HOP_MERGE_MS - 1) })).toBe(true);
    expect(continuesHop(hop, { accountId: 1, startedAt: at(HOP_MERGE_MS) })).toBe(false);
  });

  it('needs a hop and the same account', () => {
    expect(continuesHop({ ...hop, endReason: 'logout' }, { accountId: 1, startedAt: at(1) })).toBe(
      false,
    );
    expect(continuesHop({ ...hop, endedAt: null }, { accountId: 1, startedAt: at(1) })).toBe(false);
    expect(continuesHop(hop, { accountId: 2, startedAt: at(1) })).toBe(false);
  });
});

describe('isOnline', () => {
  const ingest = '2026-11-08T20:00:00.000Z';
  const at = (ms: number) => Date.parse(ingest) + ms;
  const open = { endedAt: null, startReceived: true };

  it('is online for 75 minutes after the last ingest while the session is open', () => {
    expect(ONLINE_LIMIT_MS).toBe(75 * 60_000);
    expect(isOnline(open, ingest, at(0))).toBe(true);
    expect(isOnline(open, ingest, at(ONLINE_LIMIT_MS - 1))).toBe(true);
    expect(isOnline(open, ingest, at(ONLINE_LIMIT_MS))).toBe(false);
  });

  it('needs an open session whose start has arrived', () => {
    expect(isOnline(null, ingest, at(0))).toBe(false);
    expect(isOnline({ ...open, endedAt: ingest }, ingest, at(0))).toBe(false);
    expect(isOnline({ ...open, startReceived: false }, ingest, at(0))).toBe(false);
  });

  it('is offline without the facts of a 1.44.0 server', () => {
    expect(isOnline({ endedAt: null }, ingest, at(0))).toBe(false);
    expect(isOnline(open, undefined, at(0))).toBe(false);
  });
});
