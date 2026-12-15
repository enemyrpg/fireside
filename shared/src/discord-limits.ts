// Plain numbers for the Discord bot's posts (docs/discord.md), without Zod so
// the web build can use them. The schemas in schemas/api/discord.ts use them.

/** Drops older than this when they arrive are skipped while `skipOldDrops` is on. */
export const DISCORD_OLD_DROP_HOURS = 6;
/** At most this many routes. */
export const MAX_DISCORD_ROUTES = 10;
/** The highest minimum value of a route, in coins (the largest GE price). */
export const MAX_DISCORD_ROUTE_VALUE = 2_147_483_647;
