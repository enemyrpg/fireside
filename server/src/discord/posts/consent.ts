import type { DiscordPostsResponse, DiscordSharing } from '@fireside/shared';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { accountTarget, audit } from '../../audit/audit.js';
import type { Queryable } from '../../db/index.js';
import {
  accountIds,
  accounts,
  discordAccountPosts,
  discordOutbox,
  discordRoutes,
} from '../../db/schema.js';
import { getDiscordSettings } from '../settings.js';

// A user's own choice, per OSRS account, to let the bot post about it. Off
// unless they turn it on (docs/decisions/0025-discord-posts-only-with-consent.md).

/** The bot is on and at least one route is on. */
export function postsAvailable(db: Queryable, botEnabled: boolean): boolean {
  if (!botEnabled) return false;
  return (
    db
      .select({ id: discordRoutes.id })
      .from(discordRoutes)
      .where(eq(discordRoutes.enabled, true))
      .limit(1)
      .get() !== undefined
  );
}

/**
 * What the server posts, for users to see where they turn posts on: the
 * routes that are on (never channel IDs), and the admin's choices.
 */
export function sharing(db: Queryable): DiscordSharing {
  const { postNames, skipOldDrops, weeklyMinPlayers } = getDiscordSettings(db);
  const routes = db
    .select({
      type: discordRoutes.type,
      channelName: discordRoutes.channelName,
      minValue: discordRoutes.minValue,
    })
    .from(discordRoutes)
    .where(eq(discordRoutes.enabled, true))
    .orderBy(asc(discordRoutes.id))
    .all();
  return { routes, postNames, skipOldDrops, weeklyMinPlayers };
}

export function accountPosts(
  db: Queryable,
  userId: number,
  botEnabled: boolean,
): DiscordPostsResponse {
  const rows = db
    .select({
      accountId: accountIds.id,
      name: accounts.displayName,
      enabled: discordAccountPosts.enabled,
      weekly: discordAccountPosts.weekly,
    })
    .from(accountIds)
    .leftJoin(accounts, eq(accounts.id, accountIds.id))
    .leftJoin(discordAccountPosts, eq(discordAccountPosts.accountId, accountIds.id))
    .where(eq(accountIds.userId, userId))
    .orderBy(asc(accountIds.id))
    .all();
  return {
    available: postsAvailable(db, botEnabled),
    sharing: sharing(db),
    accounts: rows.map((row) => ({
      accountId: row.accountId,
      name: row.name === null || row.name === '' ? null : row.name,
      enabled: row.enabled ?? false,
      weekly: (row.enabled ?? false) && (row.weekly ?? false),
    })),
  };
}

/** `weekly: true` for an account whose posts are off. */
export class PostsOffError extends Error {
  constructor() {
    super('Turn posts on for the account first');
    this.name = 'PostsOffError';
  }
}

/**
 * Turns posts, or the account's own weekly summary, on or off for one of the
 * user's own accounts. Posts off turns the weekly summary off too and drops
 * the account's posts still waiting; the weekly summary off drops its own
 * that are still waiting. `false` when the account isn't theirs; throws
 * `PostsOffError` for a weekly summary without posts.
 */
export function setAccountPosts(
  db: Queryable,
  {
    userId,
    accountId,
    enabled,
    weekly,
    now,
  }: { userId: number; accountId: number; enabled?: boolean; weekly?: boolean; now: Date },
): boolean {
  const own = db
    .select({ id: accountIds.id })
    .from(accountIds)
    .where(and(eq(accountIds.id, accountId), eq(accountIds.userId, userId)))
    .get();
  if (!own) return false;
  const at = now.toISOString();
  const current = db
    .select({ enabled: discordAccountPosts.enabled, weekly: discordAccountPosts.weekly })
    .from(discordAccountPosts)
    .where(eq(discordAccountPosts.accountId, accountId))
    .get();
  const wasEnabled = current?.enabled ?? false;
  const wasWeekly = wasEnabled && (current?.weekly ?? false);
  const nextEnabled = enabled ?? wasEnabled;
  if (weekly === true && !nextEnabled) throw new PostsOffError();
  const nextWeekly = nextEnabled && (weekly ?? wasWeekly);
  if (nextEnabled === wasEnabled && nextWeekly === (current?.weekly ?? false)) return true;
  db.insert(discordAccountPosts)
    .values({ accountId, userId, enabled: nextEnabled, weekly: nextWeekly, updatedAt: at })
    .onConflictDoUpdate({
      target: discordAccountPosts.accountId,
      set: { enabled: nextEnabled, weekly: nextWeekly, updatedAt: at },
    })
    .run();
  if (!nextEnabled) cancelWaitingPosts(db, { accountId, now });
  else if (!nextWeekly) cancelWaitingWeekly(db, { accountId, now });
  audit(db, {
    actorUserId: userId,
    action: 'discord.posts.update',
    target: accountTarget(accountId),
    now,
  });
  return true;
}

/** Drops an account's own weekly summaries still waiting. */
function cancelWaitingWeekly(db: Queryable, { accountId, now }: { accountId: number; now: Date }) {
  db.update(discordOutbox)
    .set({ status: 'cancelled', finishedAt: now.toISOString() })
    .where(
      and(
        eq(discordOutbox.accountId, accountId),
        eq(discordOutbox.status, 'pending'),
        isNotNull(discordOutbox.week),
      ),
    )
    .run();
}

/** Drops the posts still waiting for an account (or, without one, for a user). */
export function cancelWaitingPosts(
  db: Queryable,
  { accountId, userId, now }: { accountId?: number; userId?: number; now: Date },
): number {
  const owner =
    accountId !== undefined
      ? eq(discordOutbox.accountId, accountId)
      : eq(discordOutbox.userId, userId ?? -1);
  return db
    .update(discordOutbox)
    .set({ status: 'cancelled', finishedAt: now.toISOString() })
    .where(and(owner, eq(discordOutbox.status, 'pending')))
    .run().changes;
}
