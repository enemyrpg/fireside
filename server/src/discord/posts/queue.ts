import { DISCORD_OLD_DROP_HOURS, type LootItem, type LootSource } from '@fireside/shared';
import { and, eq } from 'drizzle-orm';
import type { Queryable } from '../../db/index.js';
import type { StoredEvent } from '../../ingest/store.js';
import { accountIds, discordAccountPosts, discordOutbox, discordRoutes } from '../../db/schema.js';
import { getDiscordSettings } from '../settings.js';

// Fills the Discord outbox when a new event arrives (docs/discord.md). Called
// only from `storeEvents`, in the transaction that stores the event, and only
// for events that were really stored (not duplicates). A rebuild, reprocess
// or recompute replays events through the projections and never comes here,
// so nothing is posted twice and old events are never posted again.

export const OLD_DROP_MS = DISCORD_OLD_DROP_HOURS * 60 * 60 * 1000;

/** What a drop post is built from, stored as the outbox row's `payload`. */
export interface DropPostPayload {
  kind: 'valuable_drop';
  occurredAt: string;
  source: LootSource;
  killCount: number | null;
  /** The items worth at least the route's minimum, most valuable first. */
  items: { itemId: number; name: string; quantity: number; gePrice: number }[];
}

const itemValue = (item: Pick<LootItem, 'quantity' | 'gePrice'>) => item.quantity * item.gePrice;

/**
 * Adds a post for each route the event belongs in. Does nothing unless the
 * event is a drop, the bot is on, the user lets the bot post about the
 * account, and (with `skipOldDrops`) the drop is recent.
 */
export function queueDiscordPosts(
  tx: Queryable,
  { userId, event, eventId, receivedAt }: StoredEvent,
): void {
  if (event.type !== 'loot') return;
  const routes = tx
    .select({ id: discordRoutes.id, minValue: discordRoutes.minValue })
    .from(discordRoutes)
    .where(and(eq(discordRoutes.enabled, true), eq(discordRoutes.type, 'valuable_drop')))
    .all();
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

  const items = [...event.payload.items].sort((a, b) => itemValue(b) - itemValue(a));
  for (const route of routes) {
    const valuable = items.filter((item) => itemValue(item) >= route.minValue);
    if (valuable.length === 0) continue;
    const payload: DropPostPayload = {
      kind: 'valuable_drop',
      occurredAt: event.occurredAt,
      source: event.payload.source,
      killCount: event.payload.killCount ?? null,
      items: valuable.map(({ itemId, name, quantity, gePrice }) => ({
        itemId,
        name,
        quantity,
        gePrice,
      })),
    };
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
