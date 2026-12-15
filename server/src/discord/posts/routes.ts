import {
  MAX_DISCORD_ROUTES,
  type DiscordOutboxStatus,
  type DiscordRoute,
  type DiscordRouteType,
  type UpdateDiscordRouteRequest,
} from '@fireside/shared';
import { and, asc, count, desc, eq, isNotNull } from 'drizzle-orm';
import { audit, routeTarget } from '../../audit/audit.js';
import type { Queryable } from '../../db/index.js';
import { discordOutbox, discordRoutes } from '../../db/schema.js';

// Where the bot posts, chosen by the admin in Settings → Discord
// (docs/discord.md). Each change is audited with the admin as actor.

export class TooManyRoutesError extends Error {
  constructor() {
    super(`At most ${String(MAX_DISCORD_ROUTES)} routes`);
    this.name = 'TooManyRoutesError';
  }
}

const toApi = (row: typeof discordRoutes.$inferSelect): DiscordRoute => ({
  id: row.id,
  channelId: row.channelId,
  channelName: row.channelName,
  type: row.type,
  minValue: row.minValue,
  enabled: row.enabled,
  createdAt: row.createdAt,
});

export function listRoutes(db: Queryable): DiscordRoute[] {
  return db.select().from(discordRoutes).orderBy(asc(discordRoutes.id)).all().map(toApi);
}

export function getRoute(db: Queryable, routeId: number): DiscordRoute | null {
  const row = db.select().from(discordRoutes).where(eq(discordRoutes.id, routeId)).get();
  return row ? toApi(row) : null;
}

export function createRoute(
  db: Queryable,
  route: {
    channelId: string;
    channelName: string;
    type: DiscordRouteType;
    /** Only for `valuable_drop`. */
    minValue: number | null;
    enabled: boolean;
  },
  { actorUserId, now }: { actorUserId: number | null; now: Date },
): DiscordRoute {
  const existing = db.select({ n: count() }).from(discordRoutes).get()?.n ?? 0;
  if (existing >= MAX_DISCORD_ROUTES) throw new TooManyRoutesError();
  const row = db
    .insert(discordRoutes)
    .values({ ...route, createdAt: now.toISOString() })
    .returning()
    .get();
  audit(db, { actorUserId, action: 'discord.route.create', target: routeTarget(row.id), now });
  return toApi(row);
}

/** `null` when there is no such route. */
export function updateRoute(
  db: Queryable,
  routeId: number,
  patch: UpdateDiscordRouteRequest,
  { actorUserId, now }: { actorUserId: number | null; now: Date },
): DiscordRoute | null {
  const current = getRoute(db, routeId);
  if (!current) return null;
  const set = {
    ...(patch.minValue !== undefined ? { minValue: patch.minValue } : {}),
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
  };
  if (Object.keys(set).length === 0) return current;
  db.update(discordRoutes).set(set).where(eq(discordRoutes.id, routeId)).run();
  audit(db, { actorUserId, action: 'discord.route.update', target: routeTarget(routeId), now });
  return getRoute(db, routeId);
}

/** Its waiting and finished posts go with it. `false` when there is no such route. */
export function deleteRoute(
  db: Queryable,
  routeId: number,
  { actorUserId, now }: { actorUserId: number | null; now: Date },
): boolean {
  const { changes } = db.delete(discordRoutes).where(eq(discordRoutes.id, routeId)).run();
  if (changes === 0) return false;
  audit(db, { actorUserId, action: 'discord.route.delete', target: routeTarget(routeId), now });
  return true;
}

/** How many posts wait, and why the last one that failed did. */
export function outboxStatus(db: Queryable): DiscordOutboxStatus {
  const waiting =
    db.select({ n: count() }).from(discordOutbox).where(eq(discordOutbox.status, 'pending')).get()
      ?.n ?? 0;
  const failed = db
    .select({ lastError: discordOutbox.lastError, at: discordOutbox.finishedAt })
    .from(discordOutbox)
    .where(and(eq(discordOutbox.status, 'failed'), isNotNull(discordOutbox.finishedAt)))
    .orderBy(desc(discordOutbox.finishedAt), desc(discordOutbox.id))
    .limit(1)
    .get();
  return {
    waiting,
    lastError: failed?.lastError?.slice(0, 200) ?? null,
    lastErrorAt: failed?.at ?? null,
  };
}
