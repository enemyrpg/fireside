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
import { getBossIcon, getIcon, getSkillIcon } from '../../icons/store.js';
import type { JobLogger } from '../../jobs/session-timeout.js';
import { describeFailure, type DiscordClient } from '../client.js';
import { getDiscordSettings } from '../settings.js';
import type { EmojiMaker } from './emojis.js';
import { buildPost, sortedLevels, type PostImages } from './message.js';
import { OLD_DROP_MS, type PostPayload } from './queue.js';
import { weeklyDeadline } from './weekly.js';

// Sends the posts in the Discord outbox, oldest first (docs/discord.md). Run
// by the bot every few seconds while it is connected. Each post is checked
// again before it goes: the user must still let the bot post about the
// account, and the route must still be on.

/**
 * How long a post waits for its item icon, which the plugin uploads after a
 * sync. Skill and boss icons are uploaded once, so a post never waits for them.
 */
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

/** The item whose icon a post shows, or `null` when it shows none or a named one. */
function itemIconFor(payload: PostPayload): number | null {
  switch (payload.kind) {
    case 'valuable_drop':
    case 'raid_purple':
      return payload.items[0]?.itemId ?? null;
    case 'pet':
      return payload.pet?.itemId ?? null;
    default:
      return null;
  }
}

const png = (icon: { png: Uint8Array } | undefined) => (icon ? Buffer.from(icon.png) : null);

/** The icons the server has for a post: from the plugin's uploads. */
function imagesFor(db: Db, payload: PostPayload): PostImages {
  const itemId = itemIconFor(payload);
  if (itemId !== null) {
    const icon = png(getIcon(db, itemId));
    if (payload.kind !== 'valuable_drop' && payload.kind !== 'raid_purple') return { icon };
    // On trial: the boss's icon next to its name (docs/discord.md).
    const { source } = payload;
    const footerIcon = source.type === 'PLAYER' ? null : png(getBossIcon(db, source.name));
    return { icon, footerIcon };
  }
  switch (payload.kind) {
    case 'level_up': {
      const [highest] = sortedLevels(payload);
      return { icon: highest ? png(getSkillIcon(db, highest.skill)) : null };
    }
    case 'kc_milestone':
    case 'personal_best':
      return { icon: png(getBossIcon(db, payload.boss)) };
    default:
      return { icon: null };
  }
}

export interface PostSender {
  /** Sends what is due. Never throws; a run already going is not repeated. */
  run(): Promise<void>;
}

export function createPostSender({
  db,
  client,
  log,
  now,
  timeZone,
  emojis,
}: {
  db: Db;
  client: Pick<DiscordClient, 'postMessage'>;
  log: JobLogger;
  now: Clock;
  /** `TZ`: when a weekly summary is too late to send. */
  timeZone: string;
  /** Icons as emojis; without it, posts have none. */
  emojis?: Pick<EmojiMaker, 'forPost'>;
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
        weeklyConsent: discordAccountPosts.weekly,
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
          inArray(discordOutbox.status, ['sent', 'failed', 'cancelled', 'expired', 'skipped']),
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
      const payload = JSON.parse(row.payload) as PostPayload;
      // The shared weekly summary is about nobody in particular: no consent
      // to check (it only counts accounts with posts on when it was made).
      // An account's own needs its own yes as well.
      const shared = payload.kind === 'weekly_shared';
      const weekly = shared || payload.kind === 'weekly_account';
      const consent =
        shared ||
        (row.consent === true && (payload.kind !== 'weekly_account' || row.weeklyConsent === true));
      // The user turned posts off, or the admin turned the route off.
      if (!consent || !row.routeEnabled) {
        finish(row.id, 'cancelled', at);
        continue;
      }
      const late = weekly
        ? at.getTime() >= weeklyDeadline(payload, timeZone)
        : settings.skipOldDrops && at.getTime() - Date.parse(payload.occurredAt) > OLD_DROP_MS;
      if (late) {
        finish(row.id, 'expired', at);
        continue;
      }
      const itemId = itemIconFor(payload);
      const images = imagesFor(db, payload);
      const iconDeadline = Date.parse(row.createdAt) + ICON_WAIT_MS;
      if (images.icon === null && itemId !== null && at.getTime() < iconDeadline) {
        // The plugin uploads icons right after a sync: wait a little for it.
        db.update(discordOutbox)
          .set({ nextAttemptAt: new Date(iconDeadline).toISOString() })
          .where(eq(discordOutbox.id, row.id))
          .run();
        continue;
      }
      const post = buildPost(
        payload,
        { osrsName: row.osrsName, discordUserId: row.discordUserId },
        settings.postNames,
        { ...images, emojis: emojis ? await emojis.forPost(payload) : new Map() },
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
