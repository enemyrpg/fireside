import {
  HOP_MERGE_MS,
  isKnownSkill,
  type Session,
  type SessionDetailResponse,
  type SessionLoot,
  type SessionXp,
} from '@fireside/shared';

// Numbers and polling rules for Session detail.

/** At least this long before XP/h and gp/h are shown, so a few seconds don't give silly rates. */
export const MIN_RATE_SECONDS = 5 * 60;

/** `value` per hour over `seconds`, or `null` for less than `MIN_RATE_SECONDS`. */
export function perHour(value: number, seconds: number): number | null {
  return seconds >= MIN_RATE_SECONDS ? (value * 3600) / seconds : null;
}

export interface SessionNumbers {
  /** XP over known skills, like the summary (unknown skills are listed but not counted). */
  xpTotal: number;
  skillCount: number;
  /** Per hour of *active* time: XP only comes while playing. */
  xpPerHour: number | null;
  lootGeValue: number;
  dropCount: number;
  /** Per hour of the whole session (AFK included). */
  gpPerHour: number | null;
  kills: number;
  /** Bosses with kills in the session, in the API's order (by name). */
  bosses: string[];
  /** New collection log items tied to the session. */
  newCollectionLog: number;
}

/** The numbers at the top of Session detail: four, and new collection log items when there are some. */
export function sessionNumbers(detail: SessionDetailResponse): SessionNumbers {
  const { session } = detail;
  const xp = detail.xp.filter((row) => isKnownSkill(row.skill));
  const xpTotal = xp.reduce((total, row) => total + row.xpGained, 0);
  const lootGeValue = detail.loot.reduce((total, drop) => total + drop.geValue, 0);
  return {
    xpTotal,
    skillCount: xp.length,
    xpPerHour: perHour(xpTotal, session.activeSeconds),
    lootGeValue,
    dropCount: detail.loot.length,
    gpPerHour: perHour(lootGeValue, session.durationSeconds),
    kills: detail.kc.reduce((total, row) => total + row.gained, 0),
    bosses: detail.kc.filter((row) => row.gained > 0).map((row) => row.boss),
    newCollectionLog: detail.collectionLog.items.length,
  };
}

/**
 * Whether a session ended by a world hop less than 2 minutes ago, or is still
 * open: the window in which the next part of a hop may not have arrived yet.
 * Used only for the hop grace of "Online" (`isOnline` in `lib/accounts.ts`).
 */
export function isSessionLive(
  session: Pick<Session, 'endedAt' | 'endReason'>,
  nowMs = Date.now(),
): boolean {
  if (session.endedAt === null) return true;
  return session.endReason === 'hop' && nowMs - Date.parse(session.endedAt) < HOP_MERGE_MS;
}

/**
 * How a session shows (docs/design.md, "Online"):
 * - `live`: open, its account online, and the account's newest session. The
 *   Live badge, and a duration that runs on the client clock.
 * - `unsynced`: open but not live. Its account went quiet without a
 *   `session.end` or summary (offline, a killed client, or the plugin turned
 *   off), or a newer session has started. "Not synced yet", no duration.
 * - `ended`: everything else.
 */
export type SessionStatus = 'live' | 'unsynced' | 'ended';

export function sessionStatus(
  session: Pick<Session, 'endedAt'>,
  { online, newest }: { online: boolean; newest: boolean },
): SessionStatus {
  if (session.endedAt !== null) return 'ended';
  return online && newest ? 'live' : 'unsynced';
}

/**
 * Duration of a live session at `nowMs`: the time since its start. A session
 * without heartbeats has no duration until it is synced (the server counts no
 * play time before that), so the dashboard counts it on its own clock; a
 * longer stored duration (a legacy session, a client clock behind) wins.
 */
export function liveSeconds(
  session: Pick<Session, 'startedAt' | 'durationSeconds'>,
  nowMs: number,
): number {
  const elapsed = Math.floor((nowMs - Date.parse(session.startedAt)) / 1000);
  return Math.max(session.durationSeconds, elapsed, 0);
}

// --- Sections (six-row rule) ------------------------------------------------------

/** Most XP first, then by skill name. */
export function xpRows(detail: SessionDetailResponse): SessionXp[] {
  return [...detail.xp].sort(
    (a, b) => b.xpGained - a.xpGained || (a.skill < b.skill ? -1 : a.skill > b.skill ? 1 : 0),
  );
}

export type LootOrder = 'value' | 'time';

/** Drops in the chosen order: highest value first, or oldest first (as the API gives them). */
export function lootRows(loot: readonly SessionLoot[], order: LootOrder): SessionLoot[] {
  return order === 'time' ? [...loot] : [...loot].sort((a, b) => b.geValue - a.geValue);
}
