import { and, asc, eq, inArray, lt, lte } from 'drizzle-orm';
import type { Clock } from '../../auth/api-keys.js';
import type { Db } from '../../db/index.js';
import {
  accounts,
  discordAccountPosts,
  discordLinks,
  discordOutbox,
  discordRoutes,
} from '../../db/schema.js';
import { getIcon } from '../../icons/store.js';
import type { JobLogger } from '../../jobs/session-timeout.js';
import { describeFailure, type DiscordClient } from '../client.js';
import { getDiscordSettings } from '../settings.js';
import { dropPost } from './message.js';
import { OLD_DROP_MS, type DropPostPayload } from './queue.js';

// Sends the posts in the Discord outbox, oldest first (docs/discord.md). Run
// by the bot every few seconds while it is connected. Each post is checked
// again before it goes: the user must still let the bot post about the
// account, and the route must still be on.

/** How long a post waits for its item icon, which the plugin uploads after a sync. */
export const ICON_WAIT_MS = 2 * 60 * 1000;
/** Waits before trying a post again. After the last one it has failed. */
export const RETRY_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000] as const;
/** Finished posts (sent, failed, cancelled, expired) are deleted after this long. */
export const KEEP_FINISHED_MS = 30 * 24 * 60 * 60 * 1000;
/** Posts handled per run. Discord's rate limits are handled by the library. */
const BATCH = 20;

/**
 * Answers that won't change by trying again: a bad request, no access to the
 * channel, or the channel is gone.
 */
const PERMANENT = new Set([400, 401, 403, 404]);

export interface PostSender {
  /** Sends what is due. Never throws; a run already going is not repeated. */
  run(): Promise<void>;
}

export function createPostSender({
  db,
  client,
  log,
  now,
}: {
  db: Db;
  client: Pick<DiscordClient, 'postMessage'>;
  log: JobLogger;
  now: Clock;
}): PostSender {
  let running = false;

  const finish = (
    id: number,
    status: 'sent' | 'failed' | 'cancelled' | 'expired',
    at: Date,
    extra: { attempts?: number; lastError?: string } = {},
  ) => {
    db.update(discordOutbox)
      .set({ status, finishedAt: at.toISOString(), ...extra })
      .where(eq(discordOutbox.id, id))
      .run();
  };

  const due = (at: Date) =>
    db
      .select({
        id: discordOutbox.id,
        payload: discordOutbox.payload,
        attempts: discordOutbox.attempts,
        createdAt: discordOutbox.createdAt,
        channelId: discordRoutes.channelId,
        routeEnabled: discordRoutes.enabled,
        consent: discordAccountPosts.enabled,
        osrsName: accounts.displayName,
        discordUserId: discordLinks.discordUserId,
      })
      .from(discordOutbox)
      .innerJoin(discordRoutes, eq(discordRoutes.id, discordOutbox.routeId))
      .leftJoin(discordAccountPosts, eq(discordAccountPosts.accountId, discordOutbox.accountId))
      .leftJoin(accounts, eq(accounts.id, discordOutbox.accountId))
      .leftJoin(discordLinks, eq(discordLinks.userId, discordOutbox.userId))
      .where(
        and(
          eq(discordOutbox.status, 'pending'),
          lte(discordOutbox.nextAttemptAt, at.toISOString()),
        ),
      )
      .orderBy(asc(discordOutbox.id))
      .limit(BATCH)
      .all();

  const cleanUp = (at: Date) => {
    db.delete(discordOutbox)
      .where(
        and(
          inArray(discordOutbox.status, ['sent', 'failed', 'cancelled', 'expired']),
          lt(discordOutbox.finishedAt, new Date(at.getTime() - KEEP_FINISHED_MS).toISOString()),
        ),
      )
      .run();
  };

  const sendDue = async () => {
    const start = now();
    cleanUp(start);
    const settings = getDiscordSettings(db);
    for (const row of due(start)) {
      const at = now();
      // The user turned posts off, or the admin turned the route off.
      if (row.consent !== true || !row.routeEnabled) {
        finish(row.id, 'cancelled', at);
        continue;
      }
      const payload = JSON.parse(row.payload) as DropPostPayload;
      if (settings.skipOldDrops && at.getTime() - Date.parse(payload.occurredAt) > OLD_DROP_MS) {
        finish(row.id, 'expired', at);
        continue;
      }
      const first = payload.items[0];
      const icon = first ? (getIcon(db, first.itemId)?.png ?? null) : null;
      const iconDeadline = Date.parse(row.createdAt) + ICON_WAIT_MS;
      if (icon === null && first && at.getTime() < iconDeadline) {
        // The plugin uploads icons right after a sync: wait a little for it.
        db.update(discordOutbox)
          .set({ nextAttemptAt: new Date(iconDeadline).toISOString() })
          .where(eq(discordOutbox.id, row.id))
          .run();
        continue;
      }
      const post = dropPost(
        payload,
        { osrsName: row.osrsName, discordUserId: row.discordUserId },
        settings.postNames,
        icon === null ? null : Buffer.from(icon),
      );
      try {
        await client.postMessage(row.channelId, post);
        finish(row.id, 'sent', now());
      } catch (error) {
        const failure = describeFailure(error);
        const attempts = row.attempts + 1;
        const wait = RETRY_MS[attempts - 1];
        const permanent = failure.status !== null && PERMANENT.has(failure.status);
        // Status and code only: never the post, the channel or a name.
        log.warn({ ...failure, attempts }, 'Discord bot could not post');
        if (permanent || wait === undefined) {
          finish(row.id, 'failed', now(), { attempts, lastError: failure.message });
        } else {
          db.update(discordOutbox)
            .set({
              attempts,
              lastError: failure.message,
              nextAttemptAt: new Date(now().getTime() + wait).toISOString(),
            })
            .where(eq(discordOutbox.id, row.id))
            .run();
        }
      }
    }
  };

  return {
    async run() {
      if (running) return;
      running = true;
      try {
        await sendDue();
      } catch (error) {
        log.error(
          { err: { name: error instanceof Error ? error.name : 'unknown' } },
          'Discord posts failed',
        );
      } finally {
        running = false;
      }
    },
  };
}
