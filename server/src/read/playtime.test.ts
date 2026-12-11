import type { Event } from '@fireside/shared';
import { describe, expect, it } from 'vitest';
import { accounts } from '../db/schema.js';
import { PROJECTIONS } from '../projections/index.js';
import {
  emptyRun,
  eventFactory,
  ingestBatch,
  sessionIdOf,
  TEST_NOW,
  type TestRun,
} from '../projections/testing.js';
import { calendarDays, playtimeOf, playtimeSlices, spanPieces } from './playtime.js';
import { screentime, screentimeHeatmap, screentimeWorlds } from './screentime.js';
import { computeAccountWeek } from './weekly.js';

// The play-time rule (read/playtime.ts) for sessions without heartbeats: the
// span minus AFK periods, cut at local hours, with the session's own totals.
// Heartbeat sessions are covered by the screen time, calendar and weekly
// route tests, which are unchanged.

const TZ = 'Europe/Oslo';
const ms = (iso: string) => Date.parse(iso);

function run(events: readonly Event[], now = TEST_NOW): TestRun {
  const result = emptyRun();
  ingestBatch(result, events, PROJECTIONS, now);
  expect(result.failed).toEqual([]);
  return result;
}

function accountIds(test: TestRun): number[] {
  return test.database.db
    .select({ id: accounts.id })
    .from(accounts)
    .all()
    .map((row) => row.id);
}

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

describe('spanPieces', () => {
  const session = (startedAt: string, endedAt: string, activeSeconds: number, afkSeconds = 0) => ({
    startedAt,
    endedAt,
    activeSeconds,
    afkSeconds,
  });

  it('cuts at local midnight (Oslo UTC+1)', () => {
    // 23:30–00:30 local.
    expect(
      spanPieces(session('2026-11-07T22:30:00.000Z', '2026-11-07T23:30:00.000Z', 3600), [], TZ),
    ).toEqual([
      {
        at: ms('2026-11-07T22:30:00.000Z'),
        end: ms('2026-11-07T23:00:00.000Z'),
        activeSeconds: 1800,
        afkSeconds: 0,
      },
      {
        at: ms('2026-11-07T23:00:00.000Z'),
        end: ms('2026-11-07T23:30:00.000Z'),
        activeSeconds: 1800,
        afkSeconds: 0,
      },
    ]);
  });

  it('puts AFK seconds on the AFK periods and active seconds on the rest', () => {
    const pieces = spanPieces(
      session('2026-11-07T10:00:00.000Z', '2026-11-07T10:30:00.000Z', 1200, 600),
      [{ startedAt: '2026-11-07T10:10:00.000Z', endedAt: '2026-11-07T10:20:00.000Z' }],
      TZ,
    );
    expect(pieces).toEqual([
      {
        at: ms('2026-11-07T10:00:00.000Z'),
        end: ms('2026-11-07T10:30:00.000Z'),
        activeSeconds: 1200,
        afkSeconds: 600,
      },
    ]);
  });

  it('spreads the summary totals in proportion and adds up exactly', () => {
    // 10:30–11:30 UTC = 11:30–12:30 local, cut at 12:00 local. AFK 10:50–11:10,
    // half on each side. The plugin's sums differ a little from the periods.
    const pieces = spanPieces(
      session('2026-11-07T10:30:00.000Z', '2026-11-07T11:30:00.000Z', 2999, 601),
      [{ startedAt: '2026-11-07T10:50:00.000Z', endedAt: '2026-11-07T11:10:00.000Z' }],
      TZ,
    );
    expect(pieces.map((p) => p.at)).toEqual([
      ms('2026-11-07T10:30:00.000Z'),
      ms('2026-11-07T11:00:00.000Z'),
    ]);
    expect(sum(pieces.map((p) => p.activeSeconds))).toBe(2999);
    expect(sum(pieces.map((p) => p.afkSeconds))).toBe(601);
    // 1499.5 each: the earlier piece gets the extra second, so it is deterministic.
    expect(pieces.map((p) => p.activeSeconds)).toEqual([1500, 1499]);
    expect(pieces.map((p) => p.afkSeconds)).toEqual([301, 300]);
  });

  it('spreads AFK time over the whole span when no AFK period was sent', () => {
    const pieces = spanPieces(
      session('2026-11-07T10:30:00.000Z', '2026-11-07T11:30:00.000Z', 3000, 600),
      [],
      TZ,
    );
    expect(pieces.map((p) => [p.activeSeconds, p.afkSeconds])).toEqual([
      [1500, 300],
      [1500, 300],
    ]);
  });

  it('cuts at the extra points it is given (the range edges)', () => {
    const pieces = spanPieces(
      session('2026-11-07T10:00:00.000Z', '2026-11-07T10:40:00.000Z', 2400),
      [],
      TZ,
      ms('2026-11-07T10:10:00.000Z'),
      ms('2026-11-07T09:00:00.000Z'),
    );
    expect(pieces.map((p) => p.activeSeconds)).toEqual([600, 1800]);
  });

  it('gives a session of no length all its time at its start', () => {
    expect(
      spanPieces(session('2026-11-07T10:00:00.000Z', '2026-11-07T10:00:00.000Z', 5, 1), [], TZ),
    ).toEqual([
      {
        at: ms('2026-11-07T10:00:00.000Z'),
        end: ms('2026-11-07T10:00:00.000Z'),
        activeSeconds: 5,
        afkSeconds: 1,
      },
    ]);
  });

  it('handles a zone whose offset changes by 30 minutes inside an hour', () => {
    // Lord Howe Island: +10:30 → +11:00 at 02:00 local on 4 Oct 2026 (15:30 UTC).
    const pieces = spanPieces(
      session('2026-10-03T15:00:00.000Z', '2026-10-03T17:00:00.000Z', 7200),
      [],
      'Australia/Lord_Howe',
    );
    expect(pieces.length).toBeLessThan(6);
    expect(sum(pieces.map((p) => p.activeSeconds))).toBe(7200);
    expect(pieces.map((p) => p.at)).toContain(ms('2026-10-03T15:30:00.000Z'));
  });
});

describe('play time of sessions with a summary', () => {
  const f = eventFactory();

  function summarySession(
    from: string,
    to: string,
    n: number,
    options: {
      afk?: [string, string];
      afkSeconds?: number;
      world?: number;
      worldTypes?: string[];
    } = {},
  ): Event[] {
    const ids = { sessionId: sessionIdOf(n) };
    const afkSeconds =
      options.afkSeconds ?? (options.afk ? (ms(options.afk[1]) - ms(options.afk[0])) / 1000 : 0);
    return [
      f.sessionStart(from, {
        ...ids,
        world: options.world ?? 420,
        worldTypes: options.worldTypes ?? ['MEMBERS'],
      }),
      ...(options.afk ? [f.afk(options.afk[0], options.afk[1], ids)] : []),
      f.sessionSummary(from, to, { ...ids, afkSeconds }),
      f.sessionEnd(to, ids),
    ];
  }

  it('splits a session across local midnight between the two days', () => {
    // 23:00–01:00 local on 7–8 November, AFK 23:50–00:10 local.
    const test = run(
      summarySession('2026-11-07T22:00:00.000Z', '2026-11-08T00:00:00.000Z', 1, {
        afk: ['2026-11-07T22:50:00.000Z', '2026-11-07T23:10:00.000Z'],
      }),
    );
    const filter = {
      accountIds: accountIds(test),
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-15T00:00:00.000Z',
    };
    expect(calendarDays(test.database.db, filter, TZ)).toEqual([
      {
        date: '2026-11-07',
        playedSeconds: 3600,
        activeSeconds: 3000,
        afkSeconds: 600,
        sessionCount: 1,
      },
      {
        date: '2026-11-08',
        playedSeconds: 3600,
        activeSeconds: 3000,
        afkSeconds: 600,
        sessionCount: 1,
      },
    ]);
    // The session's own totals.
    expect(playtimeOf(playtimeSlices(test.database.db, filter, TZ))).toEqual({
      playedSeconds: 7200,
      activeSeconds: 6000,
      afkSeconds: 1200,
    });
    // A range that cuts the session counts only the part inside it.
    const half = { ...filter, to: '2026-11-07T23:00:00.000Z' };
    expect(playtimeOf(playtimeSlices(test.database.db, half, TZ))).toEqual({
      playedSeconds: 3600,
      activeSeconds: 3000,
      afkSeconds: 600,
    });
  });

  it('counts a session on the spring DST day in the right local hours', () => {
    // 00:30–02:30 UTC on 29 March 2026: 01:30 CET, then 03:00–04:30 CEST.
    const test = run(summarySession('2026-03-29T00:30:00.000Z', '2026-03-29T02:30:00.000Z', 1));
    const ids = accountIds(test);
    const range = { from: '2026-03-23T00:00:00.000Z', to: '2026-03-30T00:00:00.000Z' };
    expect(screentimeHeatmap(test.database.db, ids, range, TZ)).toEqual([
      { weekday: 7, hour: 1, seconds: 1800 },
      { weekday: 7, hour: 3, seconds: 3600 },
      { weekday: 7, hour: 4, seconds: 1800 },
    ]);
    expect(calendarDays(test.database.db, { accountIds: ids, ...range }, TZ)).toEqual([
      {
        date: '2026-03-29',
        playedSeconds: 7200,
        activeSeconds: 7200,
        afkSeconds: 0,
        sessionCount: 1,
      },
    ]);
  });

  it('counts a session on the autumn DST day in the repeated hour', () => {
    // 00:00–02:00 UTC on 25 October 2026: 02:00 CEST, then 02:00 CET again.
    const test = run(summarySession('2026-10-25T00:00:00.000Z', '2026-10-25T02:00:00.000Z', 1));
    const ids = accountIds(test);
    const range = { from: '2026-10-19T00:00:00.000Z', to: '2026-10-27T00:00:00.000Z' };
    expect(screentimeHeatmap(test.database.db, ids, range, TZ)).toEqual([
      { weekday: 7, hour: 2, seconds: 7200 },
    ]);
    // The 25-hour local day holds all of it.
    const result = screentime(test.database.db, ids, range, 'day', TZ, TEST_NOW.getTime());
    expect(result.buckets.find((b) => b.period === '2026-10-25')).toMatchObject({
      activeSeconds: 7200,
      afkSeconds: 0,
    });
    expect(result.stats).toMatchObject({ sessionCount: 1, longestSessionSeconds: 7200 });
  });

  it('gives an open session no play time until it is synced', () => {
    const ids = { sessionId: sessionIdOf(1) };
    const test = run(
      [
        f.sessionStart('2026-11-09T10:00:00.000Z', ids),
        f.afk('2026-11-09T10:10:00.000Z', '2026-11-09T10:20:00.000Z', ids),
      ],
      new Date('2026-11-09T11:00:00.000Z'),
    );
    const filter = {
      accountIds: accountIds(test),
      from: '2026-11-09T00:00:00.000Z',
      to: '2026-11-10T00:00:00.000Z',
    };
    expect(playtimeSlices(test.database.db, filter, TZ)).toEqual([]);
  });

  it('uses the summary instead of the heartbeats when a session has both', () => {
    const ids = { sessionId: sessionIdOf(1) };
    const test = run([
      f.sessionStart('2026-11-08T10:00:00.000Z', ids),
      f.heartbeat('2026-11-08T10:01:00.000Z', ids),
      f.heartbeat('2026-11-08T10:02:00.000Z', ids),
      f.sessionSummary('2026-11-08T10:00:00.000Z', '2026-11-08T10:30:00.000Z', ids),
      f.sessionEnd('2026-11-08T10:30:00.000Z', ids),
    ]);
    const filter = {
      accountIds: accountIds(test),
      from: '2026-11-08T00:00:00.000Z',
      to: '2026-11-09T00:00:00.000Z',
    };
    const slices = playtimeSlices(test.database.db, filter, TZ);
    expect(slices.every((slice) => !slice.heartbeat)).toBe(true);
    expect(playtimeOf(slices).playedSeconds).toBe(1800);
  });

  it('mixes legacy and summary sessions in screen time, worlds and the weekly summary', () => {
    const legacy = { sessionId: sessionIdOf(1) };
    const test = run([
      // Legacy, 3 heartbeat minutes on world 301 with its types.
      f.sessionStart('2026-11-02T10:00:00.000Z', legacy),
      ...['10:01', '10:02', '10:03'].map((time) =>
        f.heartbeat(`2026-11-02T${time}:00.000Z`, {
          ...legacy,
          payload: { world: 301, worldTypes: ['MEMBERS'], worldLocation: 'GERMANY' },
        }),
      ),
      f.sessionEnd('2026-11-02T10:04:00.000Z', legacy),
      // Summary sessions: a hop from 330 to 331.
      ...summarySession('2026-11-03T18:00:00.000Z', '2026-11-03T19:00:00.000Z', 2, {
        world: 330,
        worldTypes: ['MEMBERS', 'PVP'],
        afk: ['2026-11-03T18:10:00.000Z', '2026-11-03T18:20:00.000Z'],
      }),
      ...summarySession('2026-11-03T19:00:00.000Z', '2026-11-03T19:30:00.000Z', 3, {
        world: 331,
        worldTypes: ['MEMBERS'],
      }),
    ]);
    const ids = accountIds(test);
    const range = { from: '2026-11-02T00:00:00.000Z', to: '2026-11-09T00:00:00.000Z' };

    const time = screentime(test.database.db, ids, range, 'week', TZ, TEST_NOW.getTime());
    expect(time.totals).toEqual({
      playedSeconds: 180 + 5400,
      activeSeconds: 180 + 4800,
      afkSeconds: 600,
    });

    const worlds = screentimeWorlds(test.database.db, ids, range, TZ);
    expect(
      worlds.worlds.map(({ world, seconds, activeSeconds, afkSeconds, worldTypes }) => ({
        world,
        seconds,
        activeSeconds,
        afkSeconds,
        worldTypes,
      })),
    ).toEqual([
      {
        world: 330,
        seconds: 3600,
        activeSeconds: 3000,
        afkSeconds: 600,
        worldTypes: ['MEMBERS', 'PVP'],
      },
      { world: 331, seconds: 1800, activeSeconds: 1800, afkSeconds: 0, worldTypes: ['MEMBERS'] },
      { world: 301, seconds: 180, activeSeconds: 180, afkSeconds: 0, worldTypes: ['MEMBERS'] },
    ]);
    expect(worlds.worldTypes).toEqual([
      { type: 'MEMBERS', seconds: 5580 },
      { type: 'PVP', seconds: 3600 },
    ]);
    // Only heartbeats have a location.
    expect(worlds.locations).toEqual([{ location: 'GERMANY', seconds: 180 }]);

    const week = computeAccountWeek(
      test.database.db,
      ids[0] ?? 0,
      { start: ms('2026-11-01T23:00:00.000Z'), end: ms('2026-11-08T23:00:00.000Z') },
      TZ,
      TEST_NOW.getTime(),
    );
    expect(week.playtime).toEqual({
      activeSeconds: 4980,
      afkSeconds: 600,
      previousWeekPlayedSeconds: 0,
      byWorld: { 301: 180, 330: 3600, 331: 1800 },
    });
  });
});
