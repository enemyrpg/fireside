import {
  DISCORD_LEVEL_MILESTONES,
  DISCORD_OLD_DROP_HOURS,
  isDiscordKcMilestone,
  isNewPetMessage,
  isRaidPurple,
  normalizeBossName,
  raidOf,
  type DiscordRouteType,
  type Event,
  type LootItem,
  type LootSource,
} from '@fireside/shared';
import { and, desc, eq, gt, lt } from 'drizzle-orm';
import type { Queryable } from '../../db/index.js';
import type { StoredEvent } from '../../ingest/store.js';
import {
  accountIds,
  discordAccountPosts,
  discordOutbox,
  discordRoutes,
  events,
} from '../../db/schema.js';
import { getDiscordSettings } from '../settings.js';
import type { WeeklySharedPayload } from './weekly.js';

// Fills the Discord outbox when a new event arrives (docs/discord.md). Called
// only from `storeEvents`, in the transaction that stores the event, and only
// for events that were really stored (not duplicates). A rebuild, reprocess
// or recompute replays events through the projections and never comes here,
// so nothing is posted twice and old events are never posted again.
//
// Level-ups, quests and diaries compare a snapshot with the account's
// previous one, read from the raw events: the projections run after this
// transaction, so the derived tables don't have this batch yet. The first
// snapshot of an account never posts, and neither does one that arrives
// after a later one (late, out of order).

export const OLD_DROP_MS = DISCORD_OLD_DROP_HOURS * 60 * 60 * 1000;

interface PostItem {
  itemId: number;
  name: string;
  quantity: number;
  gePrice: number;
}

/** A drop, or a raid's unique from its chest. */
export interface DropPostPayload {
  kind: 'valuable_drop' | 'raid_purple';
  occurredAt: string;
  source: LootSource;
  killCount: number | null;
  /** The items to show (worth the minimum, or the purples), most valuable first. */
  items: PostItem[];
}

export interface PetPostPayload {
  kind: 'pet';
  occurredAt: string;
  /** The plugin's guess, or `null` when it couldn't tell. */
  pet: { itemId: number; name: string } | null;
  source: { type: 'ACTIVITY' | 'SKILL'; name: string } | null;
}

export interface LevelPostPayload {
  kind: 'level_up';
  occurredAt: string;
  /** Each skill that reached a milestone level, at the highest one it passed. */
  levels: { skill: string; level: number }[];
}

export interface KcPostPayload {
  kind: 'kc_milestone';
  occurredAt: string;
  /** Normalized (`normalizeBossName`). */
  boss: string;
  killCount: number;
}

export interface PbPostPayload {
  kind: 'personal_best';
  occurredAt: string;
  boss: string;
  seconds: number;
  teamSize: number | null;
  killCount: number;
}

export interface QuestPostPayload {
  kind: 'quest';
  occurredAt: string;
  /** Names as in the game. */
  quests: string[];
}

export interface DiaryPostPayload {
  kind: 'diary';
  occurredAt: string;
  diaries: { region: string; tier: string }[];
}

/** What a post is built from, stored as the outbox row's `payload`. */
export type PostPayload =
  | DropPostPayload
  | PetPostPayload
  | LevelPostPayload
  | KcPostPayload
  | PbPostPayload
  | QuestPostPayload
  | DiaryPostPayload
  | WeeklySharedPayload;

type PayloadOf<T extends Event['type']> = Extract<Event, { type: T }>['payload'];

const itemValue = (item: Pick<LootItem, 'quantity' | 'gePrice'>) => item.quantity * item.gePrice;

const postItem = ({ itemId, name, quantity, gePrice }: LootItem): PostItem => ({
  itemId,
  name,
  quantity,
  gePrice,
});

/** True when an item is a unique ("purple") of the raid a drop came from. */
export function isPurpleFrom(source: LootSource, itemId: number): boolean {
  if (source.name === null) return false;
  const raid = raidOf(normalizeBossName(source.name));
  return raid !== undefined && isRaidPurple(raid, itemId);
}

interface Route {
  id: number;
  channelId: string;
  type: DiscordRouteType;
  minValue: number | null;
}

/** The route types an event can be posted in. */
function typesFor(event: Event): DiscordRouteType[] {
  switch (event.type) {
    case 'loot':
      return ['valuable_drop', 'raid_purple'];
    case 'pet.drop':
      return ['pet'];
    case 'xp.snapshot':
      return ['level_up'];
    case 'kc':
      return ['kc_milestone', 'personal_best'];
    case 'quests.snapshot':
      return ['quest'];
    case 'diaries.snapshot':
      return ['diary'];
    default:
      return [];
  }
}

/**
 * The payload of the account's newest earlier event of the same type, or
 * `undefined`: there is none, or a newer one already arrived.
 */
function previousPayload(tx: Queryable, { userId, event, eventId }: StoredEvent): unknown {
  const newer = tx
    .select({ id: events.eventId })
    .from(events)
    .where(
      and(
        eq(events.userId, userId),
        eq(events.accountHash, event.accountHash),
        eq(events.type, event.type),
        gt(events.occurredAt, event.occurredAt),
      ),
    )
    .limit(1)
    .get();
  if (newer) return undefined;
  const row = tx
    .select({ id: events.eventId, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.userId, userId),
        eq(events.accountHash, event.accountHash),
        eq(events.type, event.type),
        lt(events.occurredAt, event.occurredAt),
      ),
    )
    .orderBy(desc(events.occurredAt), desc(events.eventId))
    .limit(1)
    .get();
  if (!row || row.id === eventId) return undefined;
  return JSON.parse(row.payload) as unknown;
}

function dropPayload(
  event: Extract<Event, { type: 'loot' }>,
  route: Route,
): DropPostPayload | null {
  const items = [...event.payload.items].sort((a, b) => itemValue(b) - itemValue(a));
  const shown =
    route.type === 'raid_purple'
      ? items.filter((item) => isPurpleFrom(event.payload.source, item.itemId))
      : items.filter((item) => itemValue(item) >= (route.minValue ?? Infinity));
  if (shown.length === 0) return null;
  return {
    kind: route.type === 'raid_purple' ? 'raid_purple' : 'valuable_drop',
    occurredAt: event.occurredAt,
    source: event.payload.source,
    killCount: event.payload.killCount ?? null,
    items: shown.map(postItem),
  };
}

function levelPayload(
  occurredAt: string,
  now: PayloadOf<'xp.snapshot'>,
  before: PayloadOf<'xp.snapshot'>,
): LevelPostPayload | null {
  const levels: { skill: string; level: number }[] = [];
  for (const [skill, value] of Object.entries(now.skills)) {
    const was = before.skills[skill]?.level;
    if (was === undefined) continue;
    const passed = DISCORD_LEVEL_MILESTONES.filter((level) => was < level && value.level >= level);
    const highest = passed[passed.length - 1];
    if (highest !== undefined) levels.push({ skill, level: highest });
  }
  return levels.length === 0 ? null : { kind: 'level_up', occurredAt, levels };
}

function kcPayload(event: Extract<Event, { type: 'kc' }>, route: Route): PostPayload | null {
  const boss = normalizeBossName(event.payload.boss);
  const { killCount } = event.payload;
  if (route.type === 'kc_milestone') {
    return isDiscordKcMilestone(killCount)
      ? { kind: 'kc_milestone', occurredAt: event.occurredAt, boss, killCount }
      : null;
  }
  const seconds = event.payload.personalBestSeconds ?? event.payload.timeSeconds;
  if (event.payload.personalBest !== true || seconds === undefined) return null;
  return {
    kind: 'personal_best',
    occurredAt: event.occurredAt,
    boss,
    seconds,
    teamSize: event.payload.teamSize ?? null,
    killCount,
  };
}

function questPayload(
  occurredAt: string,
  now: PayloadOf<'quests.snapshot'>,
  before: PayloadOf<'quests.snapshot'>,
): QuestPostPayload | null {
  const done = new Set(
    before.quests.filter((quest) => quest.state === 'FINISHED').map((quest) => quest.quest),
  );
  // A quest the previous snapshot didn't list is new to the game, not news.
  const known = new Set(before.quests.map((quest) => quest.quest));
  const quests = now.quests
    .filter(
      (quest) => quest.state === 'FINISHED' && known.has(quest.quest) && !done.has(quest.quest),
    )
    .map((quest) => quest.name);
  return quests.length === 0 ? null : { kind: 'quest', occurredAt, quests };
}

function diaryPayload(
  occurredAt: string,
  now: PayloadOf<'diaries.snapshot'>,
  before: PayloadOf<'diaries.snapshot'>,
): DiaryPostPayload | null {
  const key = (entry: { region: string; tier: string }) => `${entry.region}:${entry.tier}`;
  const done = new Set(before.diaries.filter((entry) => entry.completed).map(key));
  const known = new Set(before.diaries.map(key));
  const diaries = now.diaries
    .filter((entry) => entry.completed && known.has(key(entry)) && !done.has(key(entry)))
    .map(({ region, tier }) => ({ region, tier }));
  return diaries.length === 0 ? null : { kind: 'diary', occurredAt, diaries };
}

/** The payload for a route, or `null` when the event isn't one to post there. */
function payloadFor(event: Event, route: Route, previous: () => unknown): PostPayload | null {
  switch (event.type) {
    case 'loot':
      return dropPayload(event, route);
    case 'pet.drop': {
      // A pet the account already had is not news.
      if (!isNewPetMessage(event.payload.message)) return null;
      const { guessedPet, guessedSource } = event.payload;
      return {
        kind: 'pet',
        occurredAt: event.occurredAt,
        pet: guessedPet ? { itemId: guessedPet.itemId, name: guessedPet.name } : null,
        source: guessedSource ? { type: guessedSource.type, name: guessedSource.name } : null,
      };
    }
    case 'kc':
      return kcPayload(event, route);
    case 'xp.snapshot': {
      const before = previous() as PayloadOf<'xp.snapshot'> | undefined;
      return before ? levelPayload(event.occurredAt, event.payload, before) : null;
    }
    case 'quests.snapshot': {
      const before = previous() as PayloadOf<'quests.snapshot'> | undefined;
      return before ? questPayload(event.occurredAt, event.payload, before) : null;
    }
    case 'diaries.snapshot': {
      const before = previous() as PayloadOf<'diaries.snapshot'> | undefined;
      return before ? diaryPayload(event.occurredAt, event.payload, before) : null;
    }
    default:
      return null;
  }
}

/**
 * Adds a post for each route the event belongs in. Does nothing unless the
 * bot is on, a route takes this kind of event, the user lets the bot post
 * about the account, and (with `skipOldDrops`) the event is recent.
 */
export function queueDiscordPosts(tx: Queryable, stored: StoredEvent): void {
  const { userId, event, eventId, receivedAt } = stored;
  const types = typesFor(event);
  if (types.length === 0) return;
  const routes = tx
    .select({
      id: discordRoutes.id,
      channelId: discordRoutes.channelId,
      type: discordRoutes.type,
      minValue: discordRoutes.minValue,
    })
    .from(discordRoutes)
    .where(eq(discordRoutes.enabled, true))
    .all()
    .filter((route) => types.includes(route.type));
  if (routes.length === 0) return;

  // A new account has no consent yet: its row is made by the projections.
  const consent = tx
    .select({ accountId: accountIds.id })
    .from(accountIds)
    .innerJoin(discordAccountPosts, eq(discordAccountPosts.accountId, accountIds.id))
    .where(
      and(
        eq(accountIds.userId, userId),
        eq(accountIds.accountHash, event.accountHash),
        eq(discordAccountPosts.enabled, true),
      ),
    )
    .get();
  if (!consent) return;

  const age = Date.parse(receivedAt) - Date.parse(event.occurredAt);
  if (age > OLD_DROP_MS && getDiscordSettings(tx).skipOldDrops) return;

  // Read once, and only when a route needs it.
  let before: { value: unknown } | undefined;
  const previous = () => (before ??= { value: previousPayload(tx, stored) }).value;

  const posts = routes.flatMap((route) => {
    const payload = payloadFor(event, route, previous);
    return payload ? [{ route, payload }] : [];
  });
  // A purple that is also a valuable drop: one post per channel, the purple one.
  const purpleChannels = new Set(
    posts
      .filter(({ payload }) => payload.kind === 'raid_purple')
      .map(({ route }) => route.channelId),
  );
  for (const { route, payload } of posts) {
    if (payload.kind === 'valuable_drop' && purpleChannels.has(route.channelId)) continue;
    tx.insert(discordOutbox)
      .values({
        userId,
        accountId: consent.accountId,
        eventId,
        routeId: route.id,
        payload: JSON.stringify(payload),
        status: 'pending',
        nextAttemptAt: receivedAt,
        createdAt: receivedAt,
      })
      .onConflictDoNothing()
      .run();
  }
}
