import {
  addDays,
  DISCORD_WEEKLY_DROP_VALUE,
  DISCORD_WEEKLY_POST_DAYS,
  DISCORD_WEEKLY_POST_HOUR,
  fromLocal,
  periodAt,
  periodKey,
  toLocal,
  type DiscordWeeklyStatus,
  type WeeklyResponse,
} from '@fireside/shared';
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { Queryable } from '../../db/index.js';
import {
  accountIds,
  discordAccountPosts,
  discordOutbox,
  discordRoutes,
  lootEvents,
  lootItems,
  users,
} from '../../db/schema.js';
import { weeklySummary } from '../../read/weekly.js';
import { getDiscordSettings } from '../settings.js';

// The weekly summaries in Discord (docs/discord.md), on Mondays: the shared
// one, last week's total for every account whose user turned posts on,
// without names; and an account's own, for accounts whose user said yes to it.
// The bot checks every minute while connected; a week's summary is added to
// the outbox once per route (and account, for an account's own: a unique key),
// so a restart or rebuild never posts it again. With fewer players than the admin's minimum nothing is
// posted: a total of one or two players says too much about each of them.

/** How many skills and bosses the summary names. */
const TOP = 3;

/**
 * Last week's numbers: in the shared summary summed over every player in it
 * and never per player, in an account's own summary the account's.
 */
export interface WeeklyTotals {
  playedSeconds: number;
  /**
   * The same accounts' play time the week before, or `null` without one to
   * compare with: in the shared summary when fewer than the minimum players
   * played then (a change would say too much about them), in an account's own
   * when it didn't play then.
   */
  previousPlayedSeconds: number | null;
  xpGained: number;
  levelsGained: number;
  /** The skills with the most XP gained, together. */
  topSkills: { skill: string; xp: number }[];
  lootValue: number;
  /** Items worth at least `DISCORD_WEEKLY_DROP_VALUE` (quantity × GE price). */
  bigDrops: number;
  /** The most valuable item of the week, without who got it. */
  bestDrop: { itemId: number; name: string; quantity: number; geValue: number } | null;
  bossKills: number;
  /** The bosses with the most kills, together. */
  topBosses: { boss: string; kills: number }[];
  pets: number;
  clogItems: number;
  quests: number;
  diaryTiers: number;
}

export interface WeeklySharedPayload {
  kind: 'weekly_shared';
  /** Local ISO week, e.g. `2026-W50`. */
  week: string;
  /** The week `[start, end)` in UTC. */
  start: string;
  end: string;
  /** Its first and last local day, `YYYY-MM-DD`. */
  firstDay: string;
  lastDay: string;
  /** Users (not accounts) with posts on and activity in the week. */
  players: number;
  minPlayers: number;
  /** `null` when skipped: too few players. */
  totals: WeeklyTotals | null;
}

/** An account's own last week (a `weekly_account` route). */
export interface WeeklyAccountPayload {
  kind: 'weekly_account';
  week: string;
  start: string;
  end: string;
  firstDay: string;
  lastDay: string;
  /** `null` when skipped: nothing happened in the account's week. */
  totals: WeeklyTotals | null;
}

export type WeeklyPayload = WeeklySharedPayload | WeeklyAccountPayload;

/**
 * The week whose summary is due at `nowMs`, or `null`: from Monday at
 * `DISCORD_WEEKLY_POST_HOUR` until `DISCORD_WEEKLY_POST_DAYS` later, last
 * week's. Later, that week is skipped (the bot was down all that time).
 */
export function weeklyDue(
  nowMs: number,
  timeZone: string,
): { week: string; start: number; end: number; deadline: number } | null {
  const current = periodAt(nowMs, 'week', timeZone);
  const monday = toLocal(current.start, timeZone);
  const from = fromLocal(monday, DISCORD_WEEKLY_POST_HOUR, 0, timeZone);
  const deadline = fromLocal(
    addDays(monday, DISCORD_WEEKLY_POST_DAYS),
    DISCORD_WEEKLY_POST_HOUR,
    0,
    timeZone,
  );
  if (nowMs < from || nowMs >= deadline) return null;
  const previous = periodAt(current.start - 1, 'week', timeZone);
  return {
    week: periodKey(previous.start, 'week', timeZone),
    start: previous.start,
    end: previous.end,
    deadline,
  };
}

/** Something happened in the account's week (a change of bank value alone doesn't count). */
function active(week: WeeklyResponse): boolean {
  return (
    week.playtime !== null ||
    week.xp !== null ||
    week.loot !== null ||
    week.kc !== null ||
    week.pets !== null ||
    week.collectionLog !== null ||
    week.quests !== null
  );
}

/** Accounts with posts on, of users who aren't disabled. */
function consentingAccounts(db: Queryable): { accountId: number; userId: number }[] {
  return db
    .select({ accountId: accountIds.id, userId: accountIds.userId })
    .from(accountIds)
    .innerJoin(discordAccountPosts, eq(discordAccountPosts.accountId, accountIds.id))
    .innerJoin(users, eq(users.id, accountIds.userId))
    .where(and(eq(discordAccountPosts.enabled, true), isNull(users.disabledAt)))
    .all();
}

function bigDrops(db: Queryable, ids: readonly number[], start: number, end: number): number {
  if (ids.length === 0) return 0;
  return (
    db
      .select({ n: sql<number>`count(*)` })
      .from(lootEvents)
      .innerJoin(lootItems, eq(lootItems.lootEventId, lootEvents.id))
      .where(
        and(
          inArray(lootEvents.accountId, ids),
          gte(lootEvents.occurredAt, new Date(start).toISOString()),
          lt(lootEvents.occurredAt, new Date(end).toISOString()),
          sql`${lootItems.quantity} * ${lootItems.gePriceEach} >= ${DISCORD_WEEKLY_DROP_VALUE}`,
        ),
      )
      .get()?.n ?? 0
  );
}

/** Last week's summary, with the players counted the same way. */
export function weeklyShared(
  db: Queryable,
  due: { week: string; start: number; end: number },
  { timeZone, nowMs, minPlayers }: { timeZone: string; nowMs: number; minPlayers: number },
): WeeklySharedPayload {
  const activeIds: number[] = [];
  const players = new Set<number>();
  // Of those, who played the week before: the change is only shown with enough of them.
  const playedBefore = new Set<number>();
  for (const { accountId, userId } of consentingAccounts(db)) {
    const own = weeklySummary(db, [accountId], due.week, timeZone, nowMs);
    if (!active(own)) continue;
    activeIds.push(accountId);
    players.add(userId);
    if ((own.playtime?.previousWeekPlayedSeconds ?? 0) > 0) playedBefore.add(userId);
  }
  const base = {
    kind: 'weekly_shared' as const,
    week: due.week,
    start: new Date(due.start).toISOString(),
    end: new Date(due.end).toISOString(),
    firstDay: periodKey(due.start, 'day', timeZone),
    lastDay: periodKey(due.end - 1, 'day', timeZone),
    players: players.size,
    minPlayers,
  };
  if (players.size < minPlayers) return { ...base, totals: null };

  const week = weeklySummary(db, activeIds, due.week, timeZone, nowMs);
  return {
    ...base,
    totals: totalsOf(db, week, activeIds, due, {
      previousPlayedSeconds:
        playedBefore.size >= minPlayers ? (week.playtime?.previousWeekPlayedSeconds ?? 0) : null,
    }),
  };
}

/** The numbers a weekly post shows, from the dashboard's weekly summary of `ids`. */
function totalsOf(
  db: Queryable,
  week: WeeklyResponse,
  ids: readonly number[],
  due: { start: number; end: number },
  { previousPlayedSeconds }: { previousPlayedSeconds: number | null },
): WeeklyTotals {
  // Only the item: never the account, session or source, so it names nobody.
  const best = week.loot?.topDrops[0];
  const bosses = [...(week.kc?.bosses ?? [])].sort(
    (a, b) => b.gained - a.gained || a.boss.localeCompare(b.boss),
  );
  return {
    playedSeconds: week.playtime?.playedSeconds ?? 0,
    previousPlayedSeconds,
    xpGained: week.xp?.xpGained ?? 0,
    levelsGained: week.xp?.levelsGained ?? 0,
    topSkills: (week.xp?.topSkills ?? [])
      .slice(0, TOP)
      .map(({ skill, xpGained }) => ({ skill, xp: xpGained })),
    lootValue: week.loot?.geValue ?? 0,
    bigDrops: bigDrops(db, ids, due.start, due.end),
    bestDrop: best
      ? { itemId: best.itemId, name: best.name, quantity: best.quantity, geValue: best.geValue }
      : null,
    bossKills: bosses.reduce((sum, boss) => sum + boss.gained, 0),
    topBosses: bosses.slice(0, TOP).map(({ boss, gained }) => ({ boss, kills: gained })),
    pets: week.pets?.pets.length ?? 0,
    clogItems: week.collectionLog?.newItems ?? 0,
    quests: week.quests?.quests.length ?? 0,
    diaryTiers: week.quests?.diaries.length ?? 0,
  };
}

/** An account's own last week, or `totals: null` when nothing happened in it. */
export function weeklyOfAccount(
  db: Queryable,
  accountId: number,
  due: { week: string; start: number; end: number },
  { timeZone, nowMs }: { timeZone: string; nowMs: number },
): WeeklyAccountPayload {
  const week = weeklySummary(db, [accountId], due.week, timeZone, nowMs);
  const before = week.playtime?.previousWeekPlayedSeconds ?? 0;
  return {
    kind: 'weekly_account',
    week: due.week,
    start: new Date(due.start).toISOString(),
    end: new Date(due.end).toISOString(),
    firstDay: periodKey(due.start, 'day', timeZone),
    lastDay: periodKey(due.end - 1, 'day', timeZone),
    totals: active(week)
      ? totalsOf(db, week, [accountId], due, {
          previousPlayedSeconds: before > 0 ? before : null,
        })
      : null,
  };
}

/** Accounts whose user said yes to their own weekly summary. */
function weeklyAccounts(db: Queryable): { accountId: number; userId: number }[] {
  return db
    .select({ accountId: accountIds.id, userId: accountIds.userId })
    .from(accountIds)
    .innerJoin(discordAccountPosts, eq(discordAccountPosts.accountId, accountIds.id))
    .innerJoin(users, eq(users.id, accountIds.userId))
    .where(
      and(
        eq(discordAccountPosts.enabled, true),
        eq(discordAccountPosts.weekly, true),
        isNull(users.disabledAt),
      ),
    )
    .all();
}

/**
 * Adds last week's shared summary to the outbox for each shared summary
 * route that doesn't have it yet, when one is due. Too few players: a
 * `skipped` row, so the admin sees why, and the week isn't looked at again.
 */
export function queueWeeklySummaries(
  db: Queryable,
  { now, timeZone }: { now: Date; timeZone: string },
): void {
  const nowMs = now.getTime();
  const due = weeklyDue(nowMs, timeZone);
  if (!due) return;
  queueShared(db, due, { now, timeZone });
  queueAccounts(db, due, { now, timeZone });
}

function queueShared(
  db: Queryable,
  due: { week: string; start: number; end: number },
  { now, timeZone }: { now: Date; timeZone: string },
): void {
  const nowMs = now.getTime();
  const routes = db
    .select({ id: discordRoutes.id })
    .from(discordRoutes)
    .where(and(eq(discordRoutes.enabled, true), eq(discordRoutes.type, 'weekly_shared')))
    .all();
  const done = new Set(
    db
      .select({ routeId: discordOutbox.routeId })
      .from(discordOutbox)
      .where(and(eq(discordOutbox.week, due.week), isNull(discordOutbox.accountId)))
      .all()
      .map((row) => row.routeId),
  );
  const todo = routes.filter((route) => !done.has(route.id));
  if (todo.length === 0) return;

  const at = now.toISOString();
  const { weeklyMinPlayers } = getDiscordSettings(db);
  const payload = weeklyShared(db, due, { timeZone, nowMs, minPlayers: weeklyMinPlayers });
  const skipped = payload.totals === null;
  for (const route of todo) {
    db.insert(discordOutbox)
      .values({
        week: due.week,
        routeId: route.id,
        payload: JSON.stringify(payload),
        status: skipped ? 'skipped' : 'pending',
        nextAttemptAt: at,
        createdAt: at,
        finishedAt: skipped ? at : null,
      })
      .onConflictDoNothing()
      .run();
  }
}

/**
 * Adds each account's own last week to the outbox, once per route and
 * account, for the accounts whose user said yes. A week with nothing in it
 * gets a `skipped` row, so it isn't looked at again.
 */
function queueAccounts(
  db: Queryable,
  due: { week: string; start: number; end: number },
  { now, timeZone }: { now: Date; timeZone: string },
): void {
  const routes = db
    .select({ id: discordRoutes.id })
    .from(discordRoutes)
    .where(and(eq(discordRoutes.enabled, true), eq(discordRoutes.type, 'weekly_account')))
    .all();
  if (routes.length === 0) return;
  const done = new Set(
    db
      .select({ routeId: discordOutbox.routeId, accountId: discordOutbox.accountId })
      .from(discordOutbox)
      .where(and(eq(discordOutbox.week, due.week), isNotNull(discordOutbox.accountId)))
      .all()
      .map((row) => `${String(row.routeId)}:${String(row.accountId)}`),
  );
  const at = now.toISOString();
  for (const { accountId, userId } of weeklyAccounts(db)) {
    const todo = routes.filter((route) => !done.has(`${String(route.id)}:${String(accountId)}`));
    if (todo.length === 0) continue;
    const payload = weeklyOfAccount(db, accountId, due, { timeZone, nowMs: now.getTime() });
    const skipped = payload.totals === null;
    for (const route of todo) {
      db.insert(discordOutbox)
        .values({
          userId,
          accountId,
          week: due.week,
          routeId: route.id,
          payload: JSON.stringify(payload),
          status: skipped ? 'skipped' : 'pending',
          nextAttemptAt: at,
          createdAt: at,
          finishedAt: skipped ? at : null,
        })
        .onConflictDoNothing()
        .run();
    }
  }
}

/** Until when a week's summary may still be sent. */
export function weeklyDeadline(payload: WeeklyPayload, timeZone: string): number {
  const after = periodAt(Date.parse(payload.end), 'week', timeZone);
  const monday = toLocal(after.start, timeZone);
  return fromLocal(
    addDays(monday, DISCORD_WEEKLY_POST_DAYS),
    DISCORD_WEEKLY_POST_HOUR,
    0,
    timeZone,
  );
}

const STATUS: Record<string, DiscordWeeklyStatus['status'] | undefined> = {
  pending: 'waiting',
  sent: 'sent',
  failed: 'failed',
  expired: 'expired',
  cancelled: 'expired',
  skipped: 'skipped',
};

/** The newest shared weekly summary, for Settings → Discord. */
export function weeklyStatus(db: Queryable): DiscordWeeklyStatus | null {
  const row = db
    .select({ status: discordOutbox.status, payload: discordOutbox.payload })
    .from(discordOutbox)
    .where(and(isNull(discordOutbox.accountId), sql`${discordOutbox.week} IS NOT NULL`))
    .orderBy(desc(discordOutbox.week), desc(discordOutbox.id))
    .limit(1)
    .get();
  if (!row) return null;
  const payload = JSON.parse(row.payload) as WeeklySharedPayload;
  return {
    week: payload.week,
    status: STATUS[row.status] ?? 'failed',
    players: payload.players,
    minPlayers: payload.minPlayers,
  };
}
