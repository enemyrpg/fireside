import {
  addDays,
  daysBetween,
  fromLocal,
  localHourAt,
  periodKey,
  periodsBetween,
  toLocal,
  type Bucket,
  type HeatmapCell,
  type PlaytimeTotals,
  type ScreentimeBucket,
  type ScreentimeStats,
  type WorldTime,
} from '@fireside/shared';
import type { Queryable } from '../db/index.js';
import {
  groupByPeriod,
  playtimeOf,
  playtimeSlices,
  secondsPerSession,
  type PlaytimeSlice,
} from './playtime.js';

// Screen time. All numbers come from the play-time rule in `playtime.ts`
// (heartbeats, or a session's span minus AFK), so they always match the
// calendar for the same range.

/** Half-open `[from, to)` in UTC. */
export interface TimeRange {
  from: string;
  to: string;
}

/** Days in the default range: today and the 29 days before it. */
export const DEFAULT_RANGE_DAYS = 30;

const iso = (ms: number) => new Date(ms).toISOString();

/** Last 30 local days: local midnight 29 days ago until the next local midnight. */
export function defaultRange(nowMs: number, timeZone: string): TimeRange {
  const today = toLocal(nowMs, timeZone);
  return {
    from: iso(fromLocal(addDays(today, 1 - DEFAULT_RANGE_DAYS), 0, 0, timeZone)),
    to: iso(fromLocal(addDays(today, 1), 0, 0, timeZone)),
  };
}

/** Whether `ms` is the start of a local day. */
function isLocalMidnight(ms: number, timeZone: string): boolean {
  return fromLocal(toLocal(ms, timeZone), 0, 0, timeZone) === ms;
}

/**
 * The range just before `range`, of the same length. When both ends are
 * local midnights it is the same number of local days, so a week with a DST
 * change compares with the previous local week, not one shifted by an hour.
 */
export function previousRange(range: TimeRange, timeZone: string): TimeRange {
  const fromMs = Date.parse(range.from);
  const toMs = Date.parse(range.to);
  if (isLocalMidnight(fromMs, timeZone) && isLocalMidnight(toMs, timeZone)) {
    const first = toLocal(fromMs, timeZone);
    const days = daysBetween(first, toLocal(toMs, timeZone));
    return { from: iso(fromLocal(addDays(first, -days), 0, 0, timeZone)), to: range.from };
  }
  return { from: iso(fromMs - (toMs - fromMs)), to: range.from };
}

export interface ScreentimeResult {
  buckets: ScreentimeBucket[];
  totals: PlaytimeTotals;
  previous: PlaytimeTotals | null;
  stats: ScreentimeStats;
}

/** Active/AFK per period (every period overlapping the range), totals, previous range and stats. */
export function screentime(
  db: Queryable,
  accountIds: readonly number[],
  range: TimeRange,
  bucket: Bucket,
  timeZone: string,
  nowMs: number,
): ScreentimeResult {
  const slices = playtimeSlices(db, { accountIds, ...range }, timeZone);
  const fromMs = Date.parse(range.from);
  const toMs = Date.parse(range.to);

  const groups = new Map(
    groupByPeriod(slices, bucket, timeZone).map((group) => [group.start, group.slices]),
  );
  const buckets = periodsBetween(fromMs, toMs, bucket, timeZone).map((period) => {
    const time = playtimeOf(groups.get(period.start) ?? []);
    return {
      period: periodKey(period.start, bucket, timeZone),
      start: iso(period.start),
      activeSeconds: time.activeSeconds,
      afkSeconds: time.afkSeconds,
    };
  });

  const previousSlices = playtimeSlices(
    db,
    { accountIds, ...previousRange(range, timeZone) },
    timeZone,
  );
  const totals = playtimeOf(slices);
  // Days that have started: future days don't lower the average.
  const pastEnd = Math.min(toMs, nowMs);
  const days = pastEnd > fromMs ? periodsBetween(fromMs, pastEnd, 'day', timeZone).length : 0;
  return {
    buckets,
    totals,
    previous: previousSlices.length > 0 ? playtimeOf(previousSlices) : null,
    stats: stats(slices, totals, days),
  };
}

function stats(
  slices: readonly PlaytimeSlice[],
  totals: PlaytimeTotals,
  days: number,
): ScreentimeStats {
  // Only the part of each session inside the range.
  const perSession = secondsPerSession(slices);
  const sessionCount = perSession.size;
  const played = totals.playedSeconds;
  return {
    sessionCount,
    averagePerDaySeconds: days > 0 ? Math.floor(played / days) : 0,
    averageSessionSeconds: sessionCount > 0 ? Math.floor(played / sessionCount) : 0,
    longestSessionSeconds: Math.max(0, ...perSession.values()),
    // Rounded to 4 decimals (0.0789 = 7.89 %).
    afkShare: played > 0 ? Math.round((totals.afkSeconds / played) * 10_000) / 10_000 : 0,
  };
}

export interface ScreentimeWorldsResult {
  worlds: WorldTime[];
  worldTypes: { type: string; seconds: number }[];
  locations: { location: string | null; seconds: number }[];
}

/**
 * World types from the stored JSON, each once (a repeated type would count a
 * minute twice). Bad or missing data gives no types instead of an error.
 */
export function parseTypes(json: string | null): string[] {
  if (json === null) return [];
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value)
      ? [...new Set(value.filter((type): type is string => typeof type === 'string'))]
      : [];
  } catch {
    return [];
  }
}

/** Ascending string order, independent of locale. */
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Time per world, per world type and per location. A session without
 * heartbeats has its world and types from `session.start` and no location:
 * only heartbeats count for locations, and a session whose world never
 * arrived counts for no world.
 */
export function screentimeWorlds(
  db: Queryable,
  accountIds: readonly number[],
  range: TimeRange,
  timeZone: string,
): ScreentimeWorldsResult {
  const worlds = new Map<number, WorldTime>();
  const typeSeconds = new Map<string, number>();
  const locationSeconds = new Map<string | null, number>();
  const types = new Map<string | null, string[]>();

  for (const slice of playtimeSlices(db, { accountIds, ...range }, timeZone, { world: true })) {
    const seconds = slice.activeSeconds + slice.afkSeconds;
    let parsed = types.get(slice.worldTypes);
    if (!parsed) {
      parsed = parseTypes(slice.worldTypes);
      types.set(slice.worldTypes, parsed);
    }
    for (const type of parsed) typeSeconds.set(type, (typeSeconds.get(type) ?? 0) + seconds);
    if (slice.heartbeat) {
      locationSeconds.set(slice.location, (locationSeconds.get(slice.location) ?? 0) + seconds);
    }
    if (slice.world === null) continue;

    let world = worlds.get(slice.world);
    if (!world) {
      world = {
        world: slice.world,
        seconds: 0,
        activeSeconds: 0,
        afkSeconds: 0,
        worldTypes: [],
        location: null,
        activity: null,
      };
      worlds.set(slice.world, world);
    }
    world.seconds += seconds;
    world.activeSeconds += slice.activeSeconds;
    world.afkSeconds += slice.afkSeconds;
    // Slices are oldest first: keep the latest types and the latest known location/activity.
    world.worldTypes = parsed;
    if (slice.location !== null) world.location = slice.location;
    if (slice.activity !== null) world.activity = slice.activity;
  }

  return {
    worlds: [...worlds.values()].sort((a, b) => b.seconds - a.seconds || a.world - b.world),
    worldTypes: [...typeSeconds]
      .map(([type, seconds]) => ({ type, seconds }))
      .sort((a, b) => b.seconds - a.seconds || byText(a.type, b.type)),
    locations: [...locationSeconds]
      .map(([location, seconds]) => ({ location, seconds }))
      .sort(
        (a, b) =>
          b.seconds - a.seconds ||
          (a.location === null ? 1 : 0) - (b.location === null ? 1 : 0) ||
          byText(a.location ?? '', b.location ?? ''),
      ),
  };
}

/** Time per local weekday × hour, only cells with time, Monday 00 first. */
export function screentimeHeatmap(
  db: Queryable,
  accountIds: readonly number[],
  range: TimeRange,
  timeZone: string,
): HeatmapCell[] {
  const seconds = new Map<number, number>();
  let hour: ReturnType<typeof localHourAt> | undefined;
  // No AFK split needed: the heatmap shows all play time.
  for (const slice of playtimeSlices(db, { accountIds, ...range }, timeZone, { afk: false })) {
    // Sorted slices, each inside one local hour: look up the hour only when we pass the current one.
    if (!hour || slice.at >= hour.end) hour = localHourAt(slice.at, timeZone);
    const key = hour.weekday * 100 + hour.hour;
    seconds.set(key, (seconds.get(key) ?? 0) + slice.activeSeconds + slice.afkSeconds);
  }
  return [...seconds]
    .sort(([a], [b]) => a - b)
    .map(([key, value]) => ({ weekday: Math.floor(key / 100), hour: key % 100, seconds: value }));
}
