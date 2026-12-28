import { BRANDING, DISCORD_EMOJI_LIMIT } from '@fireside/shared';
import { and, count, eq, ne } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { discordEmojis, namedIcons } from '../../db/schema.js';
import { getBossIcon, getIcon, getSkillIcon } from '../../icons/store.js';
import type { JobLogger } from '../../jobs/session-timeout.js';
import { describeFailure, type DiscordClient } from '../client.js';
import { getDiscordSettings } from '../settings.js';
import { emojiKey, type EmojiIcon, type PostEmojis } from './emoji-keys.js';
import { scaleIcon } from './icon-scale.js';
import { sortedLevels } from './message.js';
import type { PostContent } from './milestones.js';

// Skill, boss and raid icons from the plugin as emojis in posts, plus one coin
// icon next to a drop's value (docs/discord.md,
// docs/decisions/0026-icons-as-discord-emojis.md). The bot makes them on its
// own Discord application the first time a post needs one, and keeps one per
// icon image: an icon that changes gets a new emoji and the old one is deleted.
// A post never waits for an emoji: without one it is plain text.

/** New emojis one post may make; the rest of its icons stay text this time. */
export const MAX_NEW_EMOJIS_PER_POST = 3;
/** After a failed upload, the same icon is not tried again for this long. */
export const EMOJI_RETRY_MS = 60 * 60 * 1000;
/** Emojis deleted per cleanup run, to stay far from Discord's rate limits. */
export const EMOJI_DELETES_PER_RUN = 5;

/**
 * The coin icons, the largest stack first. The server keeps one icon per item
 * ID, and the plugin sends coins (995) as a single coin, so today that is the
 * one there is. When the server can store bigger stacks, they go first in this
 * list: the drop posts then use the largest it has, and the emoji follows.
 */
export const COIN_ICON_ITEM_IDS: readonly number[] = [995];

/** The icons a post shows as emojis. */
export function emojiIconsFor(payload: PostContent): EmojiIcon[] {
  switch (payload.kind) {
    case 'valuable_drop':
    case 'raid_purple':
      return [{ kind: 'COINS' }];
    case 'pet':
      if (payload.source === null) return [];
      // An activity is a boss or raid when the server has its icon.
      return payload.source.type === 'SKILL'
        ? [{ kind: 'SKILL', name: payload.source.name }]
        : [{ kind: 'BOSS', name: payload.source.name }];
    case 'level_up':
      return sortedLevels(payload).map(({ skill }) => ({ kind: 'SKILL', name: skill }));
    case 'kc_milestone':
    case 'personal_best':
      return [{ kind: 'BOSS', name: payload.boss }];
    case 'milestones':
      return [
        ...[...payload.personalBests, ...payload.killCounts].map(({ boss }) => ({
          kind: 'BOSS' as const,
          name: boss,
        })),
        ...sortedLevels(payload).map(({ skill }) => ({ kind: 'SKILL' as const, name: skill })),
      ];
    case 'weekly_shared':
    case 'weekly_account':
      return payload.totals
        ? [
            ...payload.totals.topSkills.map(({ skill }) => ({
              kind: 'SKILL' as const,
              name: skill,
            })),
            ...payload.totals.topBosses.map(({ boss }) => ({ kind: 'BOSS' as const, name: boss })),
          ]
        : [];
    default:
      return [];
  }
}

/** The largest coin icon the server has. */
function coinIcon(db: Db) {
  for (const itemId of COIN_ICON_ITEM_IDS) {
    const icon = getIcon(db, itemId);
    if (icon) return icon;
  }
  return undefined;
}

function iconFor(db: Db, icon: EmojiIcon) {
  switch (icon.kind) {
    case 'SKILL':
      return getSkillIcon(db, icon.name);
    case 'BOSS':
      return getBossIcon(db, icon.name);
    case 'COINS':
      return coinIcon(db);
  }
}

/**
 * The emoji's name at Discord: the short name, the icon's name and a bit of
 * its hash, so two icons never share one (`fireside_vorkath_1a2b`). Discord
 * allows 2–32 letters, digits and underscores.
 */
export function emojiName(icon: EmojiIcon, sha256: string): string {
  const prefix = `${BRANDING.shortName}_`;
  const suffix = `_${sha256.slice(0, 4)}`;
  const label = icon.kind === 'COINS' ? 'coins' : icon.name;
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'icon';
  return `${prefix}${slug.slice(0, 32 - prefix.length - suffix.length)}${suffix}`;
}

export interface EmojiMaker {
  /**
   * The emojis for a post's icons, making those that are missing (at most
   * `MAX_NEW_EMOJIS_PER_POST`). Never throws: an icon without an emoji is
   * left out, and the post shows plain text there.
   */
  forPost(payload: PostContent): Promise<PostEmojis>;
  /**
   * Deletes emojis nothing uses any more: all of them when the admin turned
   * emojis off, else those of icons that changed. Forgets those of another
   * application. A few per run. Never throws.
   */
  cleanUp(): Promise<void>;
}

export function createEmojiMaker({
  db,
  client,
  log,
  now,
  applicationId,
}: {
  db: Db;
  client: Pick<DiscordClient, 'createEmoji' | 'deleteEmoji'>;
  log: JobLogger;
  now: () => Date;
  /** The bot's application, once it is known. */
  applicationId: () => string | null;
}): EmojiMaker {
  /** Icons whose upload failed, by hash: when they may be tried again. */
  const failedUntil = new Map<string, number>();

  const stored = (appId: string, sha256: string) =>
    db
      .select({ emojiId: discordEmojis.emojiId, name: discordEmojis.name })
      .from(discordEmojis)
      .where(and(eq(discordEmojis.applicationId, appId), eq(discordEmojis.sha256, sha256)))
      .get();

  const made = (appId: string) =>
    db
      .select({ n: count() })
      .from(discordEmojis)
      .where(eq(discordEmojis.applicationId, appId))
      .get()?.n ?? 0;

  const forPost = async (payload: PostContent): Promise<PostEmojis> => {
    const emojis = new Map<string, string>();
    const appId = applicationId();
    if (appId === null || !getDiscordSettings(db).emojis) return emojis;
    let budget = MAX_NEW_EMOJIS_PER_POST;
    for (const wanted of emojiIconsFor(payload)) {
      const key = emojiKey(wanted);
      if (emojis.has(key)) continue;
      const icon = iconFor(db, wanted);
      if (!icon) continue;
      const known = stored(appId, icon.sha256);
      if (known) {
        emojis.set(key, `<:${known.name}:${known.emojiId}>`);
        continue;
      }
      const at = now().getTime();
      if (budget === 0 || (failedUntil.get(icon.sha256) ?? 0) > at) continue;
      if (made(appId) >= DISCORD_EMOJI_LIMIT) continue;
      budget -= 1;
      const name = emojiName(wanted, icon.sha256);
      try {
        const emojiId = await client.createEmoji(appId, name, scaleIcon(Buffer.from(icon.png)));
        db.insert(discordEmojis)
          .values({
            applicationId: appId,
            sha256: icon.sha256,
            emojiId,
            name,
            createdAt: now().toISOString(),
          })
          .onConflictDoNothing()
          .run();
        emojis.set(key, `<:${name}:${emojiId}>`);
      } catch (error) {
        failedUntil.set(icon.sha256, at + EMOJI_RETRY_MS);
        // Status and code only: never the icon or its name.
        log.warn({ ...describeFailure(error) }, 'Discord bot could not make an emoji');
      }
    }
    return emojis;
  };

  /** Hashes of the icons posts can show now. */
  const inUse = () =>
    new Set([
      ...db
        .select({ sha256: namedIcons.sha256 })
        .from(namedIcons)
        .all()
        .map((row) => row.sha256),
      ...(() => {
        const coins = coinIcon(db);
        return coins ? [coins.sha256] : [];
      })(),
    ]);

  const cleanUp = async () => {
    const appId = applicationId();
    if (appId === null) return;
    // Another bot's emojis: this one can't use or delete them.
    db.delete(discordEmojis).where(ne(discordEmojis.applicationId, appId)).run();
    const keep = getDiscordSettings(db).emojis ? inUse() : new Set<string>();
    const unused = db
      .select({ sha256: discordEmojis.sha256, emojiId: discordEmojis.emojiId })
      .from(discordEmojis)
      .where(eq(discordEmojis.applicationId, appId))
      .all()
      .filter((row) => !keep.has(row.sha256))
      .slice(0, EMOJI_DELETES_PER_RUN);
    for (const row of unused) {
      try {
        await client.deleteEmoji(appId, row.emojiId);
      } catch (error) {
        const failure = describeFailure(error);
        // Already gone at Discord: forget it all the same.
        if (failure.status !== 404) {
          log.warn({ ...failure }, 'Discord bot could not delete an emoji');
          continue;
        }
      }
      db.delete(discordEmojis)
        .where(and(eq(discordEmojis.applicationId, appId), eq(discordEmojis.sha256, row.sha256)))
        .run();
    }
  };

  return {
    async forPost(payload) {
      try {
        return await forPost(payload);
      } catch (error) {
        log.error(
          { err: { name: error instanceof Error ? error.name : 'unknown' } },
          'Discord emojis failed',
        );
        return new Map();
      }
    },
    async cleanUp() {
      try {
        await cleanUp();
      } catch (error) {
        log.error(
          { err: { name: error instanceof Error ? error.name : 'unknown' } },
          'Discord emoji cleanup failed',
        );
      }
    },
  };
}

/** How many emojis the bot has made, for Settings → Discord. */
export function emojiCount(db: Db): number {
  return db.select({ n: count() }).from(discordEmojis).get()?.n ?? 0;
}
