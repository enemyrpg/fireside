import {
  DISCORD_ROUTE_DETAILS,
  DISCORD_ROUTE_LABELS,
  type DiscordRouteType,
} from '@fireside/shared';
import { formatGp } from '@/format';

/**
 * What a route posts, in one line: the same words as `/fireside posts` in
 * Discord (docs/discord.md).
 */
export function routeText(
  route: { type: DiscordRouteType; minValue: number | null },
  weeklyMinPlayers?: number,
): string {
  const what =
    route.type === 'valuable_drop'
      ? `one item worth at least ${formatGp(route.minValue ?? 0)}`
      : route.type === 'weekly_shared' && weeklyMinPlayers !== undefined
        ? `${DISCORD_ROUTE_DETAILS[route.type]}, when at least ${String(weeklyMinPlayers)} players took part`
        : DISCORD_ROUTE_DETAILS[route.type];
  return `${DISCORD_ROUTE_LABELS[route.type]}: ${what}`;
}
