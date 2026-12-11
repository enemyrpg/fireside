import {
  fromLocal,
  localHourAt,
  offsetChanges,
  periodAt,
  periodKey,
  type CalendarDay,
  type PeriodUnit,
  type PlaytimeTotals,
} from '@fireside/shared';
import { and, asc, eq, gt, gte, inArray, isNotNull, lt, or } from 'drizzle-orm';
import type { Queryable } from '../db/index.js';
import { sessionAfkPeriods, sessionHeartbeats, sessions } from '../db/schema.js';
import { afkPeriodsOverlapping, type SessionAfkPeriod } from './afk-periods.js';

// Play time: the one rule for the calendar, screen time, the heatmap and the
// weekly summary, so they always show the same numbers
// (docs/architecture.md#sessions). A session counts in one of two ways:
//
// - Heartbeats (a session with heartbeats and no `session.summary`: legacy
//   plugins). Each heartbeat is one minute (60 s), placed at its own `at`. It
//   is AFK if an AFK period of the same session (real or estimated, see
//   read/afk-periods.ts) has `started_at <= at < ended_at`, otherwise active.
// - Span (every other session, once it has an end). `[started_at, ended_at]`
//   minus its AFK periods is active, the AFK periods are AFK. The session
//   row's active and AFK seconds (from its summary, if any) are spread over
//   those parts in proportion to their length, so the pieces add up to the
//   row exactly, also when the plugin's sums differ a little from the periods
//   it sent. An open session counts nothing until it is synced.
//
// Local days, weeks and hours come from `TZ`. A span is cut at every local
// hour boundary (so at midnight, and correctly on DST days) and at the edges
// of the range read, so every piece lies in one local hour.

/** Seconds one heartbeat stands for. */
export const HEARTBEAT_SECONDS = 60;

/** Play time of one session in one local hour (or less): a heartbeat, or a piece of a span. */
export interface PlaytimeSlice {
  /** UTC milliseconds where the piece starts: a heartbeat's `at`, or the piece's start. */
  at: number;
  sessionId: string;
  activeSeconds: number;
  afkSeconds: number;
  /** `true` for a heartbeat, `false` for a piece of a span. */
  heartbeat: boolean;
  /** `null` only for a span session whose world never arrived. */
  world: number | null;
  /** JSON array of world types, as stored. `null` if unknown. */
  worldTypes: string | null;
  /** Only heartbeats have these; `null` when the world list wasn't loaded. */
  location: string | null;
  activity: string | null;
}

export interface PlaytimeFilter {
  /** The accounts to read: owned account IDs, resolved by the route. */
  accountIds: readonly number[];
  /** Half-open `[from, to)` in UTC. */
  from: string;
  to: string;
}

export interface SliceOptions {
  /** Read world, world types, location and activity (otherwise `null`). Default `false`. */
  world?: boolean;
  /**
   * Split time into active and AFK. Default `true`. Without it, all time is
   * reported as active, which saves the AFK check for callers that only need
   * the total (the heatmap, last week's total).
   */
  afk?: boolean;
}

/**
 * Play time in `[from, to)` as slices, oldest first (by `at`). A slice never
 * crosses a local hour boundary in `timeZone`, so grouping by local hour,
 * day, week or month only needs its `at`. Slices without time are left out.
 */
export function playtimeSlices(
  db: Queryable,
  filter: PlaytimeFilter,
  timeZone: string,
  options: SliceOptions = {},
): PlaytimeSlice[] {
  const withAfk = options.afk ?? true;
  const withWorld = options.world ?? false;
  const heartbeats = heartbeatSlices(db, filter, withWorld, withAfk);
  const spans = spanSlices(db, filter, timeZone, withWorld, withAfk);
  return mergeByAt(heartbeats, spans);
}

/** Periods grouped by session. */
function bySession(periods: readonly SessionAfkPeriod[]): Map<string, SessionAfkPeriod[]> {
  const grouped = new Map<string, SessionAfkPeriod[]>();
  for (const period of periods) {
    const list = grouped.get(period.sessionId);
    if (list) list.push(period);
    else grouped.set(period.sessionId, [period]);
  }
  return grouped;
}

/** Most IDs in one `IN (…)` list, well below SQLite's variable limit. */
const ID_CHUNK = 500;

/**
 * Every real AFK period of the sessions, by session. Span sessions have no
 * estimates: the projection writes none for a session with a summary, and a
 * session without heartbeats has no idle heartbeats to estimate from.
 */
function realAfkPeriods(
  db: Queryable,
  sessionIds: readonly string[],
): Map<string, SessionAfkPeriod[]> {
  const periods: SessionAfkPeriod[] = [];
  for (let i = 0; i < sessionIds.length; i += ID_CHUNK) {
    periods.push(
      ...db
        .select({
          sessionId: sessionAfkPeriods.sessionId,
          startedAt: sessionAfkPeriods.startedAt,
          endedAt: sessionAfkPeriods.endedAt,
        })
        .from(sessionAfkPeriods)
        .where(inArray(sessionAfkPeriods.sessionId, sessionIds.slice(i, i + ID_CHUNK)))
        .all(),
    );
  }
  return bySession(periods);
}

/** One slice per heartbeat in `[from, to)` of a session without a summary. */
function heartbeatSlices(
  db: Queryable,
  filter: PlaytimeFilter,
  withWorld: boolean,
  withAfk: boolean,
): PlaytimeSlice[] {
  // The AFK periods that can matter are read once and checked here, which is
  // much faster than a correlated subquery per heartbeat.
  const periods = withAfk
    ? bySession(afkPeriodsOverlapping(db, filter.accountIds, filter.from, filter.to))
    : new Map<string, SessionAfkPeriod[]>();
  const base = { at: sessionHeartbeats.at, sessionId: sessionHeartbeats.sessionId };
  const columns = withWorld
    ? {
        ...base,
        world: sessionHeartbeats.world,
        worldTypes: sessionHeartbeats.worldTypes,
        location: sessionHeartbeats.worldLocation,
        activity: sessionHeartbeats.worldActivity,
      }
    : base;
  // Rows as arrays: noticeably faster than objects for tens of thousands of heartbeats.
  const rows = db
    .select(columns)
    .from(sessionHeartbeats)
    .innerJoin(sessions, eq(sessions.id, sessionHeartbeats.sessionId))
    .where(
      and(
        inArray(sessions.accountId, filter.accountIds),
        // A summary's totals replace the session's heartbeats.
        eq(sessions.hasSummary, false),
        gte(sessionHeartbeats.at, filter.from),
        lt(sessionHeartbeats.at, filter.to),
      ),
    )
    .orderBy(asc(sessionHeartbeats.at))
    .values() as [string, string, number?, string?, (string | null)?, (string | null)?][];

  return rows.map(([at, sessionId, world, worldTypes, location, activity]) => {
    // Timestamps share one format, so string comparison is chronological.
    const afk =
      withAfk && (periods.get(sessionId) ?? []).some((p) => p.startedAt <= at && at < p.endedAt);
    return {
      at: Date.parse(at),
      sessionId,
      activeSeconds: afk ? 0 : HEARTBEAT_SECONDS,
      afkSeconds: afk ? HEARTBEAT_SECONDS : 0,
      heartbeat: true,
      world: world ?? null,
      worldTypes: worldTypes ?? null,
      location: location ?? null,
      activity: activity ?? null,
    };
  });
}

interface SpanSession {
  id: string;
  startedAt: string;
  endedAt: string;
  activeSeconds: number;
  afkSeconds: number;
  world: number | null;
  worldTypes: string | null;
}

/** Slices of every closed span session that overlaps `[from, to)`, oldest first. */
function spanSlices(
  db: Queryable,
  filter: PlaytimeFilter,
  timeZone: string,
  withWorld: boolean,
  withAfk: boolean,
): PlaytimeSlice[] {
  const rows = db
    .select({
      id: sessions.id,
      startedAt: sessions.startedAt,
      endedAt: sessions.endedAt,
      activeSeconds: sessions.activeSeconds,
      afkSeconds: sessions.afkSeconds,
      world: sessions.world,
      worldTypes: sessions.worldTypes,
    })
    .from(sessions)
    .where(
      and(
        inArray(sessions.accountId, filter.accountIds),
        or(eq(sessions.hasSummary, true), eq(sessions.hasHeartbeats, false)),
        isNotNull(sessions.endedAt),
        lt(sessions.startedAt, filter.to),
        // A session of length 0 at `from` still has its time at `from`.
        or(gt(sessions.endedAt, filter.from), eq(sessions.startedAt, filter.from)),
      ),
    )
    .all() as SpanSession[];
  // All of each session's periods, not just those in range: the whole span is spread.
  const periods = realAfkPeriods(
    db,
    rows.map((row) => row.id),
  );

  const from = Date.parse(filter.from);
  const to = Date.parse(filter.to);
  const slices: PlaytimeSlice[] = [];
  for (const session of rows) {
    for (const piece of spanPieces(session, periods.get(session.id) ?? [], timeZone, from, to)) {
      if (piece.at < from || piece.at >= to) continue;
      if (piece.activeSeconds === 0 && piece.afkSeconds === 0) continue;
      slices.push({
        at: piece.at,
        sessionId: session.id,
        activeSeconds: withAfk ? piece.activeSeconds : piece.activeSeconds + piece.afkSeconds,
        afkSeconds: withAfk ? piece.afkSeconds : 0,
        heartbeat: false,
        world: withWorld ? session.world : null,
        worldTypes: withWorld ? session.worldTypes : null,
        location: null,
        activity: null,
      });
    }
  }
  return slices.sort((a, b) => a.at - b.at);
}

/** A piece of a span: `[at, end)` with its share of the session's seconds. */
export interface SpanPiece {
  at: number;
  end: number;
  activeSeconds: number;
  afkSeconds: number;
}

/**
 * The whole span `[startedAt, endedAt]` of one session, cut at local hours in
 * `timeZone` and at `cutAt` (the range edges), with the session's
 * `activeSeconds` and `afkSeconds` spread over it:
 *
 * - Active seconds over the parts no AFK period covers, AFK seconds over the
 *   parts one does, each in proportion to the length inside the piece. If a
 *   kind has seconds but no such parts (a summary with AFK time but no AFK
 *   periods sent), its seconds are spread over the whole span.
 * - Rounded to whole seconds by the largest remainder (earlier piece first
 *   on a tie), so the pieces add up to exactly the session's seconds.
 *
 * The whole span is always spread, never just the part in range, so a piece
 * has the same seconds whatever range is read (except where the range edge
 * cuts it).
 */
export function spanPieces(
  session: Pick<SpanSession, 'startedAt' | 'endedAt' | 'activeSeconds' | 'afkSeconds'>,
  afkPeriods: readonly { startedAt: string; endedAt: string }[],
  timeZone: string,
  ...cutAt: number[]
): SpanPiece[] {
  const start = Date.parse(session.startedAt);
  const end = Math.max(start, Date.parse(session.endedAt));
  if (end === start) {
    // No length: all of it at the start.
    return session.activeSeconds + session.afkSeconds === 0
      ? []
      : [{ at: start, end, activeSeconds: session.activeSeconds, afkSeconds: session.afkSeconds }];
  }

  const afk = mergedWithin(afkPeriods, start, end);
  // Where pieces start: the span's start, local hours and the cuts inside it.
  const pieceEdges = new Set<number>([start, ...hourBoundaries(start, end, timeZone)]);
  for (const cut of cutAt) if (cut > start && cut < end) pieceEdges.add(cut);
  // Elementary parts, each wholly active or wholly AFK, grouped into pieces.
  const bounds = new Set<number>([...pieceEdges, end]);
  for (const period of afk) {
    bounds.add(period.start);
    bounds.add(period.end);
  }
  const edges = [...bounds].sort((a, b) => a - b);
  const pieces: { at: number; end: number; activeMs: number; afkMs: number }[] = [];
  let periodIndex = 0;
  let piece: (typeof pieces)[number] | undefined;
  for (const [i, from] of edges.entries()) {
    const to = edges[i + 1];
    if (to === undefined) break;
    if (!piece || pieceEdges.has(from)) {
      piece = { at: from, end: to, activeMs: 0, afkMs: 0 };
      pieces.push(piece);
    }
    piece.end = to;
    while ((afk[periodIndex]?.end ?? Infinity) <= from) periodIndex += 1;
    const current = afk[periodIndex];
    if (current && current.start <= from) piece.afkMs += to - from;
    else piece.activeMs += to - from;
  }

  const lengths = pieces.map((p) => p.end - p.at);
  const active = spread(
    session.activeSeconds,
    pieces.map((p) => p.activeMs),
    lengths,
  );
  const afkSeconds = spread(
    session.afkSeconds,
    pieces.map((p) => p.afkMs),
    lengths,
  );
  return pieces.map((p, i) => ({
    at: p.at,
    end: p.end,
    activeSeconds: active[i] ?? 0,
    afkSeconds: afkSeconds[i] ?? 0,
  }));
}

interface Run {
  start: number;
  end: number;
}

/** Periods clipped to `[start, end]`, merged where they overlap or touch, sorted. */
function mergedWithin(
  periods: readonly { startedAt: string; endedAt: string }[],
  start: number,
  end: number,
): Run[] {
  const clipped = periods
    .map((p) => ({
      start: Math.max(Date.parse(p.startedAt), start),
      end: Math.min(Date.parse(p.endedAt), end),
    }))
    .filter((p) => p.start < p.end)
    .sort((a, b) => a.start - b.start);
  const merged: Run[] = [];
  for (const period of clipped) {
    const last = merged.at(-1);
    if (last && period.start <= last.end) last.end = Math.max(last.end, period.end);
    else merged.push({ ...period });
  }
  return merged;
}

/**
 * Local hour boundaries in `(start, end)`. `localHourAt` gives the end of the
 * local hour; where the offset changes inside an hour (a few zones), the
 * change itself is the boundary.
 */
function hourBoundaries(start: number, end: number, timeZone: string): number[] {
  const boundaries: number[] = [];
  let at = start;
  while (at < end) {
    let next = localHourAt(at, timeZone).end;
    if (next === at + 1) {
      // The offset changes inside this hour: cut there instead of every millisecond.
      next = offsetChanges(at + 1, at + 3_600_000 + 1, timeZone)[0] ?? at + 3_600_000;
    }
    if (next >= end) break;
    boundaries.push(next);
    at = next;
  }
  return boundaries;
}

/**
 * `total` whole seconds over the parts, in proportion to `weights`, else (no
 * weight) to `fallback`. Largest remainder, earlier part first on a tie.
 */
function spread(total: number, weights: readonly number[], fallback: readonly number[]): number[] {
  if (total === 0) return weights.map(() => 0);
  const sum = weights.reduce((a, b) => a + b, 0);
  const shares = sum > 0 ? weights : fallback;
  const shareSum = sum > 0 ? sum : fallback.reduce((a, b) => a + b, 0);
  if (shareSum === 0) return shares.map((_, i) => (i === 0 ? total : 0));
  const exact = shares.map((share) => (total * share) / shareSum);
  const result = exact.map(Math.floor);
  let left = total - result.reduce((a, b) => a + b, 0);
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    result[index] = (result[index] ?? 0) + 1;
    left -= 1;
  }
  return result;
}

/** Two lists sorted by `at`, merged into one. */
function mergeByAt(a: PlaytimeSlice[], b: PlaytimeSlice[]): PlaytimeSlice[] {
  if (b.length === 0) return a;
  if (a.length === 0) return b;
  const merged: PlaytimeSlice[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const x = a[i];
    const y = b[j];
    if (x !== undefined && (y === undefined || x.at <= y.at)) {
      merged.push(x);
      i += 1;
    } else if (y !== undefined) {
      merged.push(y);
      j += 1;
    }
  }
  return merged;
}

/** Slices of one local period: `[start, end)` in UTC milliseconds. */
export interface PeriodSlices {
  start: number;
  end: number;
  slices: PlaytimeSlice[];
}

/**
 * Sorted slices grouped by local period (`TZ`), oldest first. Only periods
 * with slices. A period across a DST change has 23 or 25 hours (days).
 */
export function groupByPeriod(
  slices: readonly PlaytimeSlice[],
  unit: PeriodUnit,
  timeZone: string,
): PeriodSlices[] {
  const groups: PeriodSlices[] = [];
  let group: PeriodSlices | undefined;
  for (const slice of slices) {
    // Slices are sorted, so a new period starts only when we pass the current one's end.
    if (!group || slice.at >= group.end) {
      group = { ...periodAt(slice.at, unit, timeZone), slices: [] };
      groups.push(group);
    }
    group.slices.push(slice);
  }
  return groups;
}

/** Played, active and AFK seconds of `slices`. */
export function playtimeOf(slices: readonly PlaytimeSlice[]): PlaytimeTotals {
  let active = 0;
  let afk = 0;
  for (const slice of slices) {
    active += slice.activeSeconds;
    afk += slice.afkSeconds;
  }
  return { playedSeconds: active + afk, activeSeconds: active, afkSeconds: afk };
}

/** Played seconds per session, in order of first appearance. */
export function secondsPerSession(slices: readonly PlaytimeSlice[]): Map<string, number> {
  const perSession = new Map<string, number>();
  for (const { sessionId, activeSeconds, afkSeconds } of slices) {
    perSession.set(sessionId, (perSession.get(sessionId) ?? 0) + activeSeconds + afkSeconds);
  }
  return perSession;
}

/** `[start, end)` of a local year in UTC milliseconds. */
export function localYear(year: number, timeZone: string): { start: number; end: number } {
  return {
    start: fromLocal({ year, month: 1, day: 1 }, 0, 0, timeZone),
    end: fromLocal({ year: year + 1, month: 1, day: 1 }, 0, 0, timeZone),
  };
}

/**
 * Play time per local day in `[from, to)` (UTC), oldest first. Only days with
 * play time. A day only partly inside the range counts only its time inside it.
 */
export function calendarDays(
  db: Queryable,
  filter: PlaytimeFilter,
  timeZone: string,
): CalendarDay[] {
  return groupByPeriod(playtimeSlices(db, filter, timeZone), 'day', timeZone).map((day) => ({
    date: periodKey(day.start, 'day', timeZone),
    ...playtimeOf(day.slices),
    sessionCount: new Set(day.slices.map((slice) => slice.sessionId)).size,
  }));
}
