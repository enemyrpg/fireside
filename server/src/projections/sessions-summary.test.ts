import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sessionAfkEstimates, sessions, weeklySummaries } from '../db/schema.js';
import { PROJECTIONS, rebuildProjections } from './index.js';
import {
  chooseSummary,
  closeTimedOutSessions,
  SESSION_PROVISIONAL_CLOSE_MS,
  SESSION_TIMEOUT_MS,
} from './sessions.js';
import {
  emptyRun,
  eventFactory,
  expectOrderIndependent,
  ingestBatch,
  runRebuild,
  sessionIdOf,
  storeOnly,
  timeOf,
  type TestRun,
} from './testing.js';

// Sessions from plugins on contract 1.44.0: no heartbeats, a `session.summary`
// just before `session.end` (docs/architecture.md#sessions). Legacy sessions
// with heartbeats are covered in sessions.test.ts.

const S1 = sessionIdOf(1);
const S2 = sessionIdOf(2);

const at = (time: string, ms = 0) => new Date(Date.parse(timeOf(time)) + ms);

function row(run: TestRun, id = S1) {
  return run.database.db.select().from(sessions).where(eq(sessions.id, id)).get();
}

interface SnapshotSession {
  id: string;
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
  world: number | null;
  worldTypes: string | null;
  durationSeconds: number;
  afkSeconds: number;
  activeSeconds: number;
  startReceived: boolean;
  hasHeartbeats: boolean;
  hasSummary: boolean;
  recovered: boolean;
}

/** The session rows of an order-independent run (same in every order). */
function rowsOf(events: Parameters<typeof expectOrderIndependent>[0]): SnapshotSession[] {
  const snapshot = expectOrderIndependent(events, { shuffles: 10 });
  return (snapshot.sessions as { sessions: SnapshotSession[] }).sessions;
}

describe('chooseSummary', () => {
  it('prefers one that is not recovered, then the latest', () => {
    const a = { id: 'a', recovered: false };
    const b = { id: 'b', recovered: true };
    const c = { id: 'c', recovered: false };
    expect(chooseSummary([a, b])).toBe(a);
    expect(chooseSummary([a, c, b])).toBe(c);
    expect(chooseSummary([b, { id: 'd', recovered: true }])?.id).toBe('d');
    expect(chooseSummary<{ recovered: boolean }>([])).toBeUndefined();
  });
});

describe('sessions with a summary', () => {
  // a) S, A, M, E in every order give the same row.
  it('a) takes active and AFK time from the summary and the end from session.end', () => {
    const f = eventFactory();
    const result = rowsOf([
      f.sessionStart('19:00', { world: 330, worldTypes: ['MEMBERS', 'PVP'] }),
      f.afk('19:10', '19:25'),
      // The plugin's own sums: 20 s of AFK it counted differently.
      f.sessionSummary('19:00', '20:00', { afkSeconds: 920, activeSeconds: 2680 }),
      f.sessionEnd('20:00'),
    ]);
    expect(result).toEqual([
      expect.objectContaining({
        id: S1,
        startedAt: timeOf('19:00'),
        endedAt: timeOf('20:00'),
        endReason: 'logout',
        world: 330,
        worldTypes: '["MEMBERS","PVP"]',
        durationSeconds: 3600,
        afkSeconds: 920,
        activeSeconds: 2680,
        startReceived: true,
        hasHeartbeats: false,
        hasSummary: true,
        recovered: false,
      }),
    ]);
  });

  // b) A summary that is not recovered never moves the start or end; a recovered one does.
  it('b) uses the summary times only when it is recovered (or there is no start/end)', () => {
    const f = eventFactory();
    const start = f.sessionStart('2026-11-08T10:00:00.000Z');
    const end = f.sessionEnd('2026-11-08T11:00:05.000Z');
    const summary = (recovered: boolean) =>
      f.sessionSummary('2026-11-08T10:00:03.000Z', '2026-11-08T11:00:00.000Z', { recovered });

    expect(rowsOf([start, summary(false), end])[0]).toMatchObject({
      startedAt: '2026-11-08T10:00:00.000Z',
      endedAt: '2026-11-08T11:00:05.000Z',
      endReason: 'logout',
      recovered: false,
    });
    expect(rowsOf([start, summary(true), end])[0]).toMatchObject({
      startedAt: '2026-11-08T10:00:03.000Z',
      endedAt: '2026-11-08T11:00:00.000Z',
      // A real end reason still wins over `crashed`.
      endReason: 'logout',
      recovered: true,
    });
    // Without a start or end, the summary's times.
    expect(rowsOf([summary(false)])[0]).toMatchObject({
      startedAt: '2026-11-08T10:00:03.000Z',
      endedAt: '2026-11-08T11:00:00.000Z',
      startReceived: false,
    });
  });

  // c) A crash: the plugin sends a recovered summary and `crashed` at the next start.
  it('c) closes a crashed session with the summary times, with or without session.end', () => {
    const f = eventFactory();
    const start = f.sessionStart('19:00');
    const afk = f.afk('19:20', '19:30');
    // Sent the next day, when the plugin starts again.
    const summary = f.sessionSummary('19:00', '19:45', {
      afkSeconds: 600,
      recovered: true,
      sentAt: '2026-11-09T09:00:00.000Z',
    });
    const end = f.sessionEnd('2026-11-09T09:00:00.000Z', { reason: 'crashed' });
    const expected = {
      startedAt: timeOf('19:00'),
      endedAt: timeOf('19:45'),
      endReason: 'crashed',
      durationSeconds: 2700,
      afkSeconds: 600,
      activeSeconds: 2100,
      recovered: true,
    };
    expect(rowsOf([start, afk, summary, end])[0]).toMatchObject(expected);
    expect(rowsOf([start, afk, summary])[0]).toMatchObject(expected);
  });

  // d) A summary without session.end (lost, or not sent yet).
  it('d) closes a session with a summary but no session.end with `ended`', () => {
    const f = eventFactory();
    expect(
      rowsOf([f.sessionStart('19:00'), f.sessionSummary('19:00', '19:30', { afkSeconds: 60 })])[0],
    ).toMatchObject({
      endedAt: timeOf('19:30'),
      endReason: 'ended',
      durationSeconds: 1800,
      afkSeconds: 60,
      activeSeconds: 1740,
    });
  });

  // e) Duplicates are rejected at ingest; two different summaries are resolved the same way every time.
  it('e) ignores a resent summary and chooses deterministically between two', () => {
    const f = eventFactory();
    const start = f.sessionStart('19:00');
    const summary = f.sessionSummary('19:00', '19:30');
    const end = f.sessionEnd('19:30');
    const run = emptyRun();
    ingestBatch(run, [start, summary, end]);
    const before = row(run);
    // Same eventId: not stored again (a `duplicate` at ingest), the row is unchanged.
    expect(storeOnly(run, [summary])).toEqual([]);
    ingestBatch(run, [summary]);
    expect(row(run)).toEqual(before);

    // Two different summaries (the plugin never sends that): the one not
    // recovered wins over a later recovered one, in any order and on rebuild.
    const crashed = f.sessionSummary('19:00', '19:20', {
      recovered: true,
      sentAt: '19:40',
    });
    const other = f.sessionSummary('19:00', '19:25', { afkSeconds: 30, sentAt: '19:25' });
    const result = rowsOf([start, summary, other, crashed, end])[0];
    // `summary` (sent 19:30) is the latest not recovered.
    expect(result).toMatchObject({ durationSeconds: 1800, afkSeconds: 0, recovered: false });
  });

  // f) Legacy sessions are unchanged (the heartbeat tests in sessions.test.ts stay as they were).
  it('f) treats a session with heartbeats and no summary as before', () => {
    const f = eventFactory();
    expect(
      rowsOf([
        f.sessionStart('19:00', { world: null }),
        f.heartbeat('19:01', { payload: { world: 301, worldTypes: ['MEMBERS'] } }),
        f.heartbeat('19:02', { payload: { world: 301, worldTypes: ['MEMBERS'] } }),
        f.sessionEnd('19:05'),
      ])[0],
    ).toMatchObject({
      world: 301,
      worldTypes: '["MEMBERS"]',
      durationSeconds: 300,
      activeSeconds: 300,
      hasHeartbeats: true,
      hasSummary: false,
    });
  });

  // g) Mixed: a summary wins over heartbeats, and no AFK estimate is written.
  it('g) takes the totals from the summary when the session also has heartbeats', () => {
    const f = eventFactory();
    const idle = { payload: { idle: true } };
    const events = [
      f.sessionStart('19:00'),
      f.heartbeat('19:01', idle),
      f.heartbeat('19:02', idle),
      f.heartbeat('19:03', idle),
      f.sessionSummary('19:00', '19:10', { afkSeconds: 100 }),
      f.sessionEnd('19:10'),
    ];
    expect(rowsOf(events)[0]).toMatchObject({
      durationSeconds: 600,
      afkSeconds: 100,
      activeSeconds: 500,
      hasHeartbeats: true,
      hasSummary: true,
    });
    const run = runRebuild(events);
    expect(run.database.db.select().from(sessionAfkEstimates).all()).toEqual([]);
  });

  // h) A session that has only started: no 10-minute timeout, a provisional close after 24 hours.
  it('h) keeps a session without heartbeats open for 24 hours, then lets a late end replace the close', () => {
    const f = eventFactory();
    const start = f.sessionStart('2026-11-08T08:00:00.000Z');
    const afk = f.afk('2026-11-08T08:10:00.000Z', '2026-11-08T08:20:00.000Z');
    const run = emptyRun();
    ingestBatch(run, [start, afk], PROJECTIONS, at('2026-11-08T08:20:00.000Z'));

    const lastEvent = '2026-11-08T08:20:00.000Z';
    closeTimedOutSessions(run.database.db, at(lastEvent, SESSION_TIMEOUT_MS));
    expect(row(run)).toMatchObject({ endedAt: null, durationSeconds: 0 });
    closeTimedOutSessions(run.database.db, at(lastEvent, SESSION_PROVISIONAL_CLOSE_MS - 1));
    expect(row(run)).toMatchObject({ endedAt: null });
    expect(
      closeTimedOutSessions(run.database.db, at(lastEvent, SESSION_PROVISIONAL_CLOSE_MS)),
    ).toBe(1);
    // Closed at its last event: the span counts up to it.
    expect(row(run)).toMatchObject({
      endedAt: lastEvent,
      endReason: 'timeout',
      durationSeconds: 1200,
      afkSeconds: 600,
    });

    // The plugin comes back two days later with the rest.
    const late = at('2026-11-10T12:00:00.000Z');
    ingestBatch(
      run,
      [
        f.sessionSummary('2026-11-08T08:00:00.000Z', '2026-11-08T10:00:00.000Z', {
          afkSeconds: 600,
        }),
        f.sessionEnd('2026-11-08T10:00:00.000Z'),
      ],
      PROJECTIONS,
      late,
    );
    expect(row(run)).toMatchObject({
      endedAt: '2026-11-08T10:00:00.000Z',
      endReason: 'logout',
      durationSeconds: 7200,
      afkSeconds: 600,
      activeSeconds: 6600,
    });
  });

  it('gives the same rows from a rebuild as from ingest plus the timeout job', () => {
    const f = eventFactory();
    const events = [
      f.sessionStart('2026-11-01T08:00:00.000Z'),
      f.sessionStart('2026-11-09T11:00:00.000Z', { sessionId: S2 }),
    ];
    const now = at('2026-11-09T12:00:00.000Z');
    const live = emptyRun();
    ingestBatch(live, events, PROJECTIONS, now);
    closeTimedOutSessions(live.database.db, now);
    const rebuilt = runRebuild(events, PROJECTIONS, now);
    const read = (run: TestRun) =>
      run.database.db
        .select({ id: sessions.id, endedAt: sessions.endedAt, endReason: sessions.endReason })
        .from(sessions)
        .orderBy(sessions.id)
        .all();
    expect(read(live)).toEqual([
      { id: S1, endedAt: '2026-11-01T08:00:00.000Z', endReason: 'timeout' },
      { id: S2, endedAt: null, endReason: null },
    ]);
    expect(read(rebuilt)).toEqual(read(live));
  });
});

describe('world and world types', () => {
  it('come from session.start, else the first heartbeat, else none', () => {
    const f = eventFactory();
    const hb = (time: string, world: number, types: string[], sessionId = S1) =>
      f.heartbeat(time, { sessionId, payload: { world, worldTypes: types } });
    const s3 = { sessionId: sessionIdOf(3) };
    const result = rowsOf([
      // From session.start (1.44.0), even with heartbeats.
      f.sessionStart('19:00', { world: 330, worldTypes: ['MEMBERS', 'SEASONAL'] }),
      hb('19:01', 301, ['MEMBERS']),
      // Legacy: world in session.start, types only in heartbeats.
      f.sessionStart('19:00', { sessionId: S2 }),
      hb('19:02', 302, ['PVP'], S2),
      hb('19:01', 303, ['MEMBERS', 'PVP'], S2),
      // Neither.
      f.sessionStart('19:00', { world: null, ...s3 }),
    ]);
    expect(result.map(({ world, worldTypes }) => ({ world, worldTypes }))).toEqual([
      { world: 330, worldTypes: '["MEMBERS","SEASONAL"]' },
      { world: 420, worldTypes: '["MEMBERS","PVP"]' },
      { world: null, worldTypes: null },
    ]);
  });

  it('keeps an empty world type list from session.start', () => {
    const f = eventFactory();
    expect(
      rowsOf([f.sessionStart('19:00', { worldTypes: [] }), f.heartbeat('19:01')])[0],
    ).toMatchObject({ worldTypes: '[]' });
  });
});

describe('session timeout job', () => {
  it('uses the 10-minute rule only for sessions with heartbeats', () => {
    const f = eventFactory();
    const run = emptyRun();
    ingestBatch(
      run,
      [f.sessionStart('19:00'), f.heartbeat('19:01'), f.sessionStart('19:00', { sessionId: S2 })],
      PROJECTIONS,
      at('19:01'),
    );
    expect(closeTimedOutSessions(run.database.db, at('19:01', SESSION_TIMEOUT_MS))).toBe(1);
    expect(row(run, S1)).toMatchObject({ endedAt: timeOf('19:01'), endReason: 'timeout' });
    expect(row(run, S2)).toMatchObject({ endedAt: null });

    expect(
      closeTimedOutSessions(run.database.db, at('19:00', SESSION_PROVISIONAL_CLOSE_MS - 1)),
    ).toBe(0);
    expect(closeTimedOutSessions(run.database.db, at('19:00', SESSION_PROVISIONAL_CLOSE_MS))).toBe(
      1,
    );
    expect(row(run, S2)).toMatchObject({ endedAt: timeOf('19:00'), endReason: 'timeout' });
  });

  it('invalidates the stored weeks of a session without heartbeats that it closes', () => {
    const f = eventFactory();
    const run = emptyRun();
    ingestBatch(run, [f.sessionStart('19:00')], PROJECTIONS, at('19:00'));
    const accountId = row(run)?.accountId ?? 0;
    const week = (isoWeek: string, start: string, end: string) => ({
      accountId,
      isoWeek,
      start,
      end,
      data: '{}',
      computedAt: '2026-11-08T00:00:00.000Z',
    });
    run.database.db
      .insert(weeklySummaries)
      .values([
        week('2026-W44', '2026-10-25T23:00:00.000Z', '2026-11-01T23:00:00.000Z'),
        week('2026-W45', '2026-11-01T23:00:00.000Z', '2026-11-08T23:00:00.000Z'),
      ])
      .run();
    closeTimedOutSessions(run.database.db, at('19:00', SESSION_PROVISIONAL_CLOSE_MS));
    expect(
      run.database.db.select({ week: weeklySummaries.isoWeek }).from(weeklySummaries).all(),
    ).toEqual([{ week: '2026-W44' }]);
  });
});

describe('rebuild of stored legacy events', () => {
  it('projects stored heartbeats and session.start with world without errors', () => {
    const f = eventFactory();
    const events = [
      f.sessionStart('19:00'),
      f.heartbeat('19:01'),
      f.heartbeat('19:02', { payload: { idle: true } }),
      f.heartbeat('19:03', { payload: { idle: true } }),
      f.afk('19:02', '19:04'),
      f.sessionEnd('19:05'),
    ];
    const run = runRebuild(events);
    expect(run.failed).toEqual([]);
    const failed = run.database.sqlite
      .prepare('SELECT count(*) FROM events WHERE projection_error IS NOT NULL')
      .pluck()
      .get();
    expect(failed).toBe(0);
    rebuildProjections(run.database.db, { projections: PROJECTIONS, now: () => at('23:00') });
    expect(row(run)).toMatchObject({ world: 420, hasHeartbeats: true, durationSeconds: 300 });
  });
});
