// Plain numbers for the Discord bot's posts (docs/discord.md), without Zod so
// the web build can use them. The schemas in schemas/api/discord.ts use them.

/** Posts about events older than this when they arrive are skipped while `skipOldDrops` is on. */
export const DISCORD_OLD_DROP_HOURS = 6;
/** At most this many routes. */
export const MAX_DISCORD_ROUTES = 10;
/** The highest minimum value of a route, in coins (the largest GE price). */
export const MAX_DISCORD_ROUTE_VALUE = 2_147_483_647;

/** What a Discord route can post, in the order the admin sees them. */
export const DISCORD_ROUTE_TYPES = [
  'valuable_drop',
  'raid_purple',
  'pet',
  'level_up',
  'kc_milestone',
  'personal_best',
  'quest',
  'diary',
  'weekly_shared',
  'weekly_account',
] as const;

/** Levels a `level_up` route posts: every 10th from 50, and 99. */
export const DISCORD_LEVEL_MILESTONES = [50, 60, 70, 80, 90, 99] as const;

/** Kill counts a `kc_milestone` route posts: 100, 500, 1,000, then every 1,000. */
export function isDiscordKcMilestone(killCount: number): boolean {
  return killCount === 100 || killCount === 500 || (killCount >= 1000 && killCount % 1000 === 0);
}

export type DiscordRouteTypeName = (typeof DISCORD_ROUTE_TYPES)[number];

/** A route type's name, as the admin and the users see it. */
export const DISCORD_ROUTE_LABELS: Record<DiscordRouteTypeName, string> = {
  valuable_drop: 'Valuable drops',
  raid_purple: 'Raid purples',
  pet: 'Pets',
  level_up: 'Level milestones',
  kc_milestone: 'Kill count milestones',
  personal_best: 'Personal bests',
  quest: 'Quests',
  diary: 'Achievement diaries',
  weekly_shared: 'Weekly summary (shared)',
  weekly_account: 'Weekly summary (per account)',
};

/**
 * What a route type posts, in a few words (the same in the dashboard and the
 * bot). A valuable drop's minimum value is not in it: each caller formats it.
 */
export const DISCORD_ROUTE_DETAILS: Record<
  Exclude<DiscordRouteTypeName, 'valuable_drop'>,
  string
> = {
  raid_purple: 'a unique from a raid chest, whatever it is worth',
  pet: 'a new pet (not a duplicate)',
  level_up: 'level 99, and every 10th level from 50',
  kc_milestone: 'kill count 100, 500, 1,000, then every 1,000',
  personal_best: 'a new personal best time',
  quest: 'a completed quest',
  diary: 'a completed achievement diary tier',
  weekly_shared: "last week's total for everyone with posts on, on Mondays, without names",
  weekly_account: "an account's own last week, on Mondays, for accounts whose user said yes",
};

/** Fewest players the shared weekly summary needs, by default. */
export const DISCORD_WEEKLY_MIN_PLAYERS = 3;
/** The admin can't go lower: with one player the total is theirs. */
export const DISCORD_WEEKLY_LOWEST_MIN_PLAYERS = 2;
export const DISCORD_WEEKLY_HIGHEST_MIN_PLAYERS = 100;
/** The shared weekly summary counts items worth at least this, in coins. */
export const DISCORD_WEEKLY_DROP_VALUE = 1_000_000;
/** Local hour on Monday (`TZ`) when last week's summary is posted. */
export const DISCORD_WEEKLY_POST_HOUR = 12;
/** Days after that a summary may still go out (the bot was down): until Wednesday noon. */
export const DISCORD_WEEKLY_POST_DAYS = 2;

/**
 * Custom emojis an application can have (Discord's limit). The bot makes skill
 * and boss icons into emojis on its own application, and stops at this.
 */
export const DISCORD_EMOJI_LIMIT = 2000;
