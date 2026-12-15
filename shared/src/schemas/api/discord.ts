import { z } from 'zod';
import { utcTimestamp } from '../common.js';

// The Discord bot, admin side (since 1.45.0, docs/discord.md):
// `GET`/`PATCH /api/v1/admin/discord` and `GET /api/v1/admin/discord/roles`.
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

export type DiscordJoinMode = z.infer<typeof discordJoinModeSchema>;
export type DiscordSettings = z.infer<typeof discordSettingsSchema>;
export type DiscordConnection = z.infer<typeof discordConnectionSchema>;
export type AdminDiscordResponse = z.infer<typeof adminDiscordResponseSchema>;
export type UpdateDiscordSettingsRequest = z.infer<typeof updateDiscordSettingsRequestSchema>;
export type DiscordRolesResponse = z.infer<typeof discordRolesResponseSchema>;
