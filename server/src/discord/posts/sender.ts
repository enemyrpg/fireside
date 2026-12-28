import { and, asc, eq, inArray, lte, notInArray, type SQL } from 'drizzle-orm';
import type { Clock } from '../../auth/api-keys.js';
import type { Db } from '../../db/index.js';
import {
  accounts,
  discordAccountPosts,
  discordLinks,
  discordOutbox,
  discordRoutes,
  users,
} from '../../db/schema.js';
import { getBossIcon, getIcon, getSkillIcon } from '../../icons/store.js';
import type { JobLogger } from '../../jobs/session-timeout.js';
import { cleanUpOutbox } from '../cleanup.js';
import { describeFailure, type DiscordClient } from '../client.js';
import { getDiscordSettings } from '../settings.js';
import type { EmojiMaker } from './emojis.js';
import { buildPost, sortedLevels, type PostImages } from './message.js';
import {
  combineMilestones,
  MILESTONE_MAX_WAIT_MS,
  MILESTONE_QUIET_MS,
  MILESTONE_TYPES,
  type MilestonePayload,
  type PostContent,
} from './milestones.js';
import { OLD_DROP_MS, type PostPayload } from './queue.js';
import { weeklyDeadline } from './weekly.js';

// Sends the posts in the Discord outbox, oldest first (docs/discord.md). Run
// by the bot every few seconds while it is connected. Each post is checked
// again before it goes: the user must still let the bot post about the
// account, and the route must still be on. Milestones that arrive together
// become one post per account and channel (milestones.ts).

/**
 * How long a post waits for its item icon, which the plugin uploads after a
 * sync. Skill and boss icons are uploaded once, so a post never waits for them.
 */
export const ICON_WAIT_MS = 2 * 60 * 1000;
/** Waits before trying a post again. After the last one it has failed. */
export const RETRY_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000] as const;
/**
 * Posts handled per run, of each sort (single posts and combined milestones).
 * Discord's rate limits are handled by the library.
 */
const BATCH = 20;

/**
 * Answers that won't change by trying again: a bad request, no access to the
 * channel, or the channel is gone.
 */
const PERMANENT = new Set([400, 401, 403, 404]);

/** The item whose icon a post shows, or `null` when it shows none or a named one. */
function itemIconFor(payload: PostContent): number | null {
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
function imagesFor(db: Db, payload: PostContent): PostImages {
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

  const pending = (...conditions: SQL[]) =>
    db
      .select({
        id: discordOutbox.id,
        payload: discordOutbox.payload,
        attempts: discordOutbox.attempts,
        nextAttemptAt: discordOutbox.nextAttemptAt,
        createdAt: discordOutbox.createdAt,
        accountId: discordOutbox.accountId,
        channelId: discordRoutes.channelId,
        routeEnabled: discordRoutes.enabled,
        consent: discordAccountPosts.enabled,
        weeklyConsent: discordAccountPosts.weekly,
        osrsName: accounts.displayName,
        discordUserId: discordLinks.discordUserId,
        userDisabledAt: users.disabledAt,
      })
      .from(discordOutbox)
      .innerJoin(discordRoutes, eq(discordRoutes.id, discordOutbox.routeId))
      .leftJoin(discordAccountPosts, eq(discordAccountPosts.accountId, discordOutbox.accountId))
      .leftJoin(accounts, eq(accounts.id, discordOutbox.accountId))
      .leftJoin(discordLinks, eq(discordLinks.userId, discordOutbox.userId))
      .leftJoin(users, eq(users.id, discordOutbox.userId))
      .where(and(eq(discordOutbox.status, 'pending'), ...conditions))
      .orderBy(asc(discordOutbox.id));

  type Row = ReturnType<ReturnType<typeof pending>['all']>[number];

  /** Finishes a post that must not go out any more. True when it may still go. */
  const mayGo = (row: Row, payload: PostPayload, at: Date): boolean => {
    // The shared weekly summary is about nobody in particular: no consent
    // to check (it only counts accounts with posts on when it was made).
    // An account's own needs its own yes as well.
    const shared = payload.kind === 'weekly_shared';
    const weekly = shared || payload.kind === 'weekly_account';
    const consent =
      shared ||
      (row.consent === true && (payload.kind !== 'weekly_account' || row.weeklyConsent === true));
    // The user turned posts off or was deactivated, or the admin turned the
    // route off.
    if (!consent || row.userDisabledAt !== null || !row.routeEnabled) {
      finish(row.id, 'cancelled', at);
      return false;
    }
    const late = weekly
      ? at.getTime() >= weeklyDeadline(payload, timeZone)
      : getDiscordSettings(db).skipOldDrops &&
        at.getTime() - Date.parse(payload.occurredAt) > OLD_DROP_MS;
    if (late) {
      finish(row.id, 'expired', at);
      return false;
    }
    return true;
  };

  /** Sends one post for the rows it is made from, which succeed or fail together. */
  const send = async (rows: readonly [Row, ...Row[]], payload: PostContent, images: PostImages) => {
    const [{ channelId, osrsName, discordUserId }] = rows;
    const post = buildPost(payload, { osrsName, discordUserId }, getDiscordSettings(db).postNames, {
      ...images,
      emojis: emojis ? await emojis.forPost(payload) : new Map(),
    });
    try {
      await client.postMessage(channelId, post);
    } catch (error) {
      const failure = describeFailure(error);
      const permanent = failure.status !== null && PERMANENT.has(failure.status);
      const at = now();
      // Status and code only: never the post, the channel or a name.
      log.warn(
        { ...failure, attempts: Math.max(...rows.map((row) => row.attempts)) + 1 },
        'Discord bot could not post',
      );
      for (const row of rows) {
        const attempts = row.attempts + 1;
        const wait = RETRY_MS[attempts - 1];
        if (permanent || wait === undefined) {
          finish(row.id, 'failed', at, { attempts, lastError: failure.message });
        } else {
          db.update(discordOutbox)
            .set({
              attempts,
              lastError: failure.message,
              nextAttemptAt: new Date(at.getTime() + wait).toISOString(),
            })
            .where(eq(discordOutbox.id, row.id))
            .run();
        }
      }
      return;
    }
    // Also the rows a better time or a higher count made superfluous: they are done.
    const at = now();
    for (const row of rows) finish(row.id, 'sent', at);
  };

  /** Drops, purples, pets and weekly summaries: one post each. */
  const sendSingles = async () => {
    const rows = pending(
      notInArray(discordRoutes.type, [...MILESTONE_TYPES]),
      lte(discordOutbox.nextAttemptAt, now().toISOString()),
    )
      .limit(BATCH)
      .all();
    for (const row of rows) {
      const at = now();
      const payload = JSON.parse(row.payload) as PostPayload;
      if (!mayGo(row, payload, at)) continue;
      const images = imagesFor(db, payload);
      const iconDeadline = Date.parse(row.createdAt) + ICON_WAIT_MS;
      if (images.icon === null && itemIconFor(payload) !== null && at.getTime() < iconDeadline) {
        // The plugin uploads icons right after a sync: wait a little for it.
        db.update(discordOutbox)
          .set({ nextAttemptAt: new Date(iconDeadline).toISOString() })
          .where(eq(discordOutbox.id, row.id))
          .run();
        continue;
      }
      await send([row], payload, images);
    }
  };

  /** True when a sync's milestones have all arrived, and no retry is waiting. */
  const settled = (rows: readonly Row[], at: Date): boolean => {
    const created = rows.map((row) => Date.parse(row.createdAt));
    return (
      rows.every((row) => Date.parse(row.nextAttemptAt) <= at.getTime()) &&
      (at.getTime() >= Math.max(...created) + MILESTONE_QUIET_MS ||
        at.getTime() >= Math.min(...created) + MILESTONE_MAX_WAIT_MS)
    );
  };

  /** Milestones: one post per account and channel, once the sync is in. */
  const sendMilestones = async () => {
    const groups = new Map<string, Row[]>();
    for (const row of pending(inArray(discordRoutes.type, [...MILESTONE_TYPES])).all()) {
      const key = `${String(row.accountId)}:${row.channelId}`;
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
    const ready = [...groups.values()].filter((rows) => settled(rows, now())).slice(0, BATCH);
    for (const rows of ready) {
      const at = now();
      const going = rows.flatMap((row) => {
        const payload = JSON.parse(row.payload) as MilestonePayload;
        return mayGo(row, payload, at) ? [{ row, payload }] : [];
      });
      const [first, ...rest] = going;
      if (!first) continue;
      const payload = combineMilestones([first.payload, ...rest.map((entry) => entry.payload)]);
      await send([first.row, ...rest.map((entry) => entry.row)], payload, imagesFor(db, payload));
    }
  };

  const sendDue = async () => {
    // Also done every hour by the cleanup job, which runs with the bot off too.
    cleanUpOutbox(db, now());
    await sendSingles();
    await sendMilestones();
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
