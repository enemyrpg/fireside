import { z } from 'zod';
import {
  DISCORD_ROUTE_TYPES,
  DISCORD_EMOJI_LIMIT,
  DISCORD_WEEKLY_HIGHEST_MIN_PLAYERS,
  DISCORD_WEEKLY_LOWEST_MIN_PLAYERS,
  MAX_DISCORD_ROUTE_VALUE,
  MAX_DISCORD_ROUTES,
} from '../../discord-limits.js';
import { utcTimestamp } from '../common.js';
import { isoWeekSchema } from './common.js';

// The Discord bot (since 1.45.0, docs/discord.md). Admin side:
// `GET`/`PATCH /api/v1/admin/discord`, `GET /api/v1/admin/discord/roles`,
// `GET /api/v1/admin/discord/channels` and the routes under
// `/api/v1/admin/discord/routes`. A user's own posts:
// `GET /api/v1/auth/discord/posts` and `PUT /api/v1/auth/discord/posts/:accountId`.
// A user's own link is in auth.ts.

/** A Discord ID (a "snowflake"): 17–20 digits. */
export const discordIdSchema = z.string().regex(/^\d{17,20}$/);

/** Who may use `/fireside join`: only members with a chosen role, or everyone in the server. */
export const discordJoinModeSchema = z.enum(['roles', 'everyone']);

/** At most this many roles may be chosen for `/fireside join`. */
export const MAX_DISCORD_JOIN_ROLES = 25;
/** How long a link from `/fireside join` works, in days. */
export const MIN_DISCORD_JOIN_DAYS = 1;
export const MAX_DISCORD_JOIN_DAYS = 7;

/**
 * Whose name a post shows: the OSRS name (default), the Discord user as a
 * mention (never a ping; needs a link, else the OSRS name), or both.
 */
export const discordPostNamesSchema = z.enum(['osrs', 'discord', 'both']);

/** The admin's choices for the bot. Stored on the server, changed without a restart. */
export const discordSettingsSchema = z.strictObject({
  /** Default `roles`: with no role chosen, nobody can join. */
  joinMode: discordJoinModeSchema,
  /** Roles that may use `/fireside join` in `roles` mode. Default none. */
  joinRoleIds: z.array(discordIdSchema).max(MAX_DISCORD_JOIN_ROLES),
  /** How long a join link works. Default 1. */
  joinDays: z.int().min(MIN_DISCORD_JOIN_DAYS).max(MAX_DISCORD_JOIN_DAYS),
  /** Whether users who join through Discord can create API keys. Default `true`. */
  joinCanCreateApiKeys: z.boolean(),
  /**
   * Whether `/fireside api-key` is on. Default `false`: the key it shows
   * passes through Discord.
   */
  apiKeyCommand: z.boolean(),
  /** Whose name posts show. Default `osrs`. */
  postNames: discordPostNamesSchema,
  /**
   * Skip drops older than `DISCORD_OLD_DROP_HOURS` when they arrive (the
   * plugin sends what it kept while the server was away), and posts still
   * waiting that long. Default `true`.
   */
  skipOldDrops: z.boolean(),
  /**
   * Fewest players (users, not accounts) with posts on and activity in the
   * week for the shared weekly summary to be posted. Default
   * `DISCORD_WEEKLY_MIN_PLAYERS`.
   */
  weeklyMinPlayers: z
    .int()
    .min(DISCORD_WEEKLY_LOWEST_MIN_PLAYERS)
    .max(DISCORD_WEEKLY_HIGHEST_MIN_PLAYERS),
  /**
   * Show the skill and boss icons from the plugin as emojis in posts. The bot
   * makes them on its own Discord application; turning this off deletes them.
   * Default `true`.
   */
  emojis: z.boolean(),
});

/**
 * What a route posts (docs/discord.md):
 * - `valuable_drop`: a drop with one item worth at least `minValue`;
 * - `raid_purple`: a unique from a raid's chest, whatever it is worth;
 * - `pet`: a new pet;
 * - `level_up`: level 99, and every 10th level from 50;
 * - `kc_milestone`: kill count 100, 500, 1,000, then every 1,000;
 * - `personal_best`: a new personal best from a kill;
 * - `quest`, `diary`: a quest (or miniquest) or diary tier completed;
 * - `weekly_shared`: last week's anonymous total, on Mondays;
 * - `weekly_account`: an account's own last week, on Mondays, with its own yes.
 */
export const discordRouteTypeSchema = z.enum(DISCORD_ROUTE_TYPES);

/** A route's minimum value, in coins. */
const routeMinValue = z.int().min(1).max(MAX_DISCORD_ROUTE_VALUE);

/** A channel name, as Discord has it. */
const channelName = z.string().min(1).max(100);

/**
 * Where the bot posts: a channel, what is posted there, and for valuable
 * drops from what value. A drop is posted when one item in it is worth at
 * least `minValue` (quantity × GE price).
 */
export const discordRouteSchema = z.strictObject({
  id: z.int().positive(),
  channelId: discordIdSchema,
  /** The channel's name when the route was made. */
  channelName,
  type: discordRouteTypeSchema,
  /** Only for `valuable_drop`; `null` for every other type. */
  minValue: routeMinValue.nullable(),
  enabled: z.boolean(),
  createdAt: utcTimestamp,
});

/** The posts the bot has to send. */
export const discordOutboxStatusSchema = z.strictObject({
  /** Posts waiting to be sent. */
  waiting: z.int().nonnegative(),
  /** Why the last post that failed did (a status or error code), or `null`. */
  lastError: z.string().max(200).nullable(),
  lastErrorAt: utcTimestamp.nullable(),
});

/**
 * The last shared weekly summary: `waiting` to be sent, `sent`, `failed`,
 * `expired` (not sent by Wednesday noon) or `skipped` (fewer than
 * `minPlayers` players).
 */
export const discordWeeklyStatusSchema = z.strictObject({
  week: isoWeekSchema,
  status: z.enum(['waiting', 'sent', 'failed', 'expired', 'skipped']),
  players: z.int().nonnegative(),
  minPlayers: z
    .int()
    .min(DISCORD_WEEKLY_LOWEST_MIN_PLAYERS)
    .max(DISCORD_WEEKLY_HIGHEST_MIN_PLAYERS),
});

/** The bot's connection, as the server last saw it. `off` when `DISCORD_ENABLED` is off. */
export const discordConnectionSchema = z.enum(['off', 'starting', 'connected', 'failed']);

/** `GET /api/v1/admin/discord` → `200`, and the `PATCH` response. */
export const adminDiscordResponseSchema = z.strictObject({
  /** `DISCORD_ENABLED`. */
  enabled: z.boolean(),
  connection: discordConnectionSchema,
  /** The last problem (a status or error code, never a token), or `null`. */
  lastError: z.string().max(200).nullable(),
  lastErrorAt: utcTimestamp.nullable(),
  /** `/fireside join` can work: login mode and `PUBLIC_URL` are set. */
  joinAvailable: z.boolean(),
  settings: discordSettingsSchema,
  /** In the order they were made. */
  routes: z.array(discordRouteSchema).max(MAX_DISCORD_ROUTES),
  outbox: discordOutboxStatusSchema,
  /** The last shared weekly summary, or `null` before the first. */
  weekly: discordWeeklyStatusSchema.nullable(),
  /** Emojis the bot has made from icons, at most `DISCORD_EMOJI_LIMIT`. */
  emojiCount: z.int().nonnegative().max(DISCORD_EMOJI_LIMIT),
});

/**
 * `PATCH /api/v1/admin/discord` body: the settings to change. `400` on
 * `body` when no field is given.
 */
export const updateDiscordSettingsRequestSchema = discordSettingsSchema.partial();

/**
 * `GET /api/v1/admin/discord/roles` → `200`: the server's roles, as Discord
 * has them now, highest first, without `@everyone` and roles that belong to a
 * bot. `409` when the bot isn't connected or Discord doesn't answer.
 */
export const discordRolesResponseSchema = z.strictObject({
  serverName: z.string().min(1).max(100),
  roles: z.array(z.strictObject({ id: discordIdSchema, name: z.string().min(1).max(100) })),
});

/**
 * `GET /api/v1/admin/discord/channels` → `200`: the server's text channels,
 * in Discord's order. `409` when the bot isn't connected or Discord doesn't
 * answer.
 */
export const discordChannelsResponseSchema = z.strictObject({
  channels: z.array(z.strictObject({ id: discordIdSchema, name: channelName })),
});

const createRouteFields = {
  channelId: discordIdSchema,
  /** Default `true`. */
  enabled: z.boolean().optional(),
};

/**
 * `POST /api/v1/admin/discord/routes` body → `200` with the admin response.
 * `minValue` is required for `valuable_drop` and not allowed for other
 * types. The channel must be one of the server's text channels (`400` on
 * `channelId` otherwise, `409` when the bot isn't connected or there are
 * `MAX_DISCORD_ROUTES` already).
 */

export const createDiscordRouteRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...createRouteFields,
    type: z.literal('valuable_drop'),
    minValue: routeMinValue,
  }),
  // Every other type has no minimum value.
  z.strictObject({
    ...createRouteFields,
    type: discordRouteTypeSchema.exclude(['valuable_drop']),
  }),
]);

/**
 * `PATCH /api/v1/admin/discord/routes/:routeId` body → `200` with the admin
 * response. `DELETE` on the same path → `204`, and its waiting posts are
 * dropped. `POST …/:routeId/test` → `204` once a test message is posted, or
 * `409` with Discord's reason.
 */
export const updateDiscordRouteRequestSchema = z.strictObject({
  /** Only for a `valuable_drop` route (`400` otherwise). */
  minValue: routeMinValue.optional(),
  enabled: z.boolean().optional(),
});

export const discordRouteParamsSchema = z.strictObject({
  // Plain digits only, as `intFromString` in common.ts (not imported here, so
  // the web build can take this module's constants without Zod).
  routeId: z
    .string()
    .regex(/^[1-9]\d*$/, 'Must be a whole number')
    .transform(Number)
    .pipe(z.int().positive()),
});

/**
 * What the server posts about the accounts whose users turned posts on, as
 * the admin chose it. Users only see it: they can't change it.
 */
export const discordSharingSchema = z.strictObject({
  /** The routes that are on, in the admin's order. No channel IDs. */
  routes: z.array(
    z.strictObject({
      type: discordRouteTypeSchema,
      channelName,
      /** Only for `valuable_drop`. */
      minValue: routeMinValue.nullable(),
    }),
  ),
  postNames: discordPostNamesSchema,
  skipOldDrops: z.boolean(),
  /** Fewest players for the shared weekly summary. */
  weeklyMinPlayers: z
    .int()
    .min(DISCORD_WEEKLY_LOWEST_MIN_PLAYERS)
    .max(DISCORD_WEEKLY_HIGHEST_MIN_PLAYERS),
});

/**
 * `GET /api/v1/auth/discord/posts` → `200`: whether the bot may post about
 * each of your own OSRS accounts, and what it posts. Off unless you turn it on.
 */
export const discordPostsResponseSchema = z.strictObject({
  /** The bot is on and the admin has turned on at least one route. */
  available: z.boolean(),
  sharing: discordSharingSchema,
  accounts: z.array(
    z.strictObject({
      accountId: z.int().positive(),
      /** The account's current name, or `null` before it is known. */
      name: z.string().min(1).nullable(),
      enabled: z.boolean(),
      /**
       * Also post the account's own weekly summary (a `weekly_account`
       * route). Only with `enabled`; off unless the user turns it on.
       */
      weekly: z.boolean(),
    }),
  ),
});

/**
 * `PUT /api/v1/auth/discord/posts/:accountId` body → `200` with the posts
 * response. At least one field. Turning `enabled` off also turns `weekly`
 * off and drops the account's posts that are still waiting; turning `weekly`
 * off drops its weekly summaries still waiting. `weekly: true` needs posts on
 * (now or in the same request), else `409`. `404` for an account that isn't
 * yours.
 */
export const updateDiscordPostsRequestSchema = z.union([
  z.strictObject({ enabled: z.boolean(), weekly: z.boolean().optional() }),
  z.strictObject({ enabled: z.boolean().optional(), weekly: z.boolean() }),
]);

export type DiscordJoinMode = z.infer<typeof discordJoinModeSchema>;
export type DiscordSettings = z.infer<typeof discordSettingsSchema>;
export type DiscordConnection = z.infer<typeof discordConnectionSchema>;
export type AdminDiscordResponse = z.infer<typeof adminDiscordResponseSchema>;
export type UpdateDiscordSettingsRequest = z.infer<typeof updateDiscordSettingsRequestSchema>;
export type DiscordRolesResponse = z.infer<typeof discordRolesResponseSchema>;
export type DiscordPostNames = z.infer<typeof discordPostNamesSchema>;
export type DiscordRouteType = z.infer<typeof discordRouteTypeSchema>;
export type DiscordWeeklyStatus = z.infer<typeof discordWeeklyStatusSchema>;
export type DiscordSharing = z.infer<typeof discordSharingSchema>;
export type DiscordRoute = z.infer<typeof discordRouteSchema>;
export type DiscordOutboxStatus = z.infer<typeof discordOutboxStatusSchema>;
export type DiscordChannelsResponse = z.infer<typeof discordChannelsResponseSchema>;
export type CreateDiscordRouteRequest = z.infer<typeof createDiscordRouteRequestSchema>;
export type UpdateDiscordRouteRequest = z.infer<typeof updateDiscordRouteRequestSchema>;
export type DiscordPostsResponse = z.infer<typeof discordPostsResponseSchema>;
export type UpdateDiscordPostsRequest = z.infer<typeof updateDiscordPostsRequestSchema>;
