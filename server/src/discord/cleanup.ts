import { and, eq, inArray, lt, lte, or } from 'drizzle-orm';
import { systemClock, type Clock } from '../auth/api-keys.js';
import type { Queryable } from '../db/index.js';
import { discordLinkCodes, discordOutbox } from '../db/schema.js';
import type { JobLogger, RunningJob } from '../jobs/session-timeout.js';
import { clearInactiveDiscordUsers } from './join.js';

// Removes Discord data that is no longer needed, whether or not the bot is on
// or connected, so what docs/data-collected.md#discord promises also holds
// after the bot is turned off.

/** Posts are deleted this long after they finished, or after they were made if they never did. */
export const KEEP_FINISHED_MS = 30 * 24 * 60 * 60 * 1000;
/** How often the cleanup runs while the server runs (also once at startup). */
export const DISCORD_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Deletes finished posts 30 days after they finished, and posts that were
 * never sent (the bot was off) 30 days after they were made. Returns how many.
 */
export function cleanUpOutbox(db: Queryable, now: Date): number {
  const before = new Date(now.getTime() - KEEP_FINISHED_MS).toISOString();
  return db
    .delete(discordOutbox)
    .where(
      or(
        and(
          inArray(discordOutbox.status, ['sent', 'failed', 'cancelled', 'expired', 'skipped']),
          lt(discordOutbox.finishedAt, before),
        ),
        and(eq(discordOutbox.status, 'pending'), lt(discordOutbox.createdAt, before)),
      ),
    )
    .run().changes;
}

/** Deletes link codes that expired. Returns how many. */
export function deleteExpiredLinkCodes(db: Queryable, now: Date): number {
  return db.delete(discordLinkCodes).where(lte(discordLinkCodes.expiresAt, now.toISOString())).run()
    .changes;
}

/** Everything above, and the Discord users on invites that are no longer active. */
export function cleanUpDiscordData(db: Queryable, now: Date): void {
  clearInactiveDiscordUsers(db, now);
  deleteExpiredLinkCodes(db, now);
  cleanUpOutbox(db, now);
}

/** Runs `cleanUpDiscordData` once right away and then every hour. Errors are logged. */
export function startDiscordCleanupJob({
  db,
  log,
  now = systemClock,
  intervalMs = DISCORD_CLEANUP_INTERVAL_MS,
}: {
  db: Queryable;
  log: JobLogger;
  now?: Clock;
  intervalMs?: number;
}): RunningJob {
  let stopped = false;
  const run = () => {
    if (stopped) return;
    try {
      cleanUpDiscordData(db, now());
    } catch (error) {
      log.error({ err: error }, 'Could not clean up old Discord data');
    }
  };
  run();
  const timer = setInterval(run, intervalMs);
  // Never keeps the process alive on its own.
  timer.unref();
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
