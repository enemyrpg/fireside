import {
  DISCORD_WEEKLY_MIN_PLAYERS,
  discordSettingsSchema,
  type DiscordSettings,
  type UpdateDiscordSettingsRequest,
} from '@fireside/shared';
import { inArray } from 'drizzle-orm';
import { audit } from '../audit/audit.js';
import type { Queryable } from '../db/index.js';
import { serverSettings } from '../db/schema.js';

// The admin's choices for the Discord bot, changed under Settings → Discord
// (docs/discord.md). Stored in `server_settings` as JSON, one row per setting
// that has been set, next to the other server settings (settings/settings.ts).
// A missing or unreadable row is the default.

export const DEFAULT_DISCORD_SETTINGS: DiscordSettings = {
  // With no role chosen, nobody can join until the admin picks one.
  joinMode: 'roles',
  joinRoleIds: [],
  joinDays: 1,
  joinCanCreateApiKeys: true,
  // The key it shows passes through Discord: only when the admin chooses.
  apiKeyCommand: false,
  // A post shows the least: the OSRS name, never the Discord user.
  postNames: 'osrs',
  skipOldDrops: true,
  // With one or two players a total says too much about each of them.
  weeklyMinPlayers: DISCORD_WEEKLY_MIN_PLAYERS,
  // Skill, boss and coin icons as emojis: the admin's own icons on their own bot.
  emojis: true,
};

type Key = keyof DiscordSettings;

const STORAGE_KEYS: Record<Key, string> = {
  joinMode: 'discord_join_mode',
  joinRoleIds: 'discord_join_role_ids',
  joinDays: 'discord_join_days',
  joinCanCreateApiKeys: 'discord_join_can_create_api_keys',
  apiKeyCommand: 'discord_api_key_command',
  postNames: 'discord_post_names',
  skipOldDrops: 'discord_skip_old_drops',
  weeklyMinPlayers: 'discord_weekly_min_players',
  emojis: 'discord_emojis',
};

const KEYS = Object.keys(STORAGE_KEYS) as Key[];

function parse<K extends Key>(key: K, raw: string | undefined): DiscordSettings[K] {
  if (raw !== undefined) {
    try {
      const value: unknown = JSON.parse(raw);
      const parsed = discordSettingsSchema.shape[key].safeParse(value);
      if (parsed.success) return parsed.data as DiscordSettings[K];
    } catch {
      // Unreadable: the default.
    }
  }
  return DEFAULT_DISCORD_SETTINGS[key];
}

export function getDiscordSettings(db: Queryable): DiscordSettings {
  const stored = new Map(
    db
      .select({ key: serverSettings.key, value: serverSettings.value })
      .from(serverSettings)
      .where(inArray(serverSettings.key, Object.values(STORAGE_KEYS)))
      .all()
      .map((row) => [row.key, row.value]),
  );
  return {
    joinMode: parse('joinMode', stored.get(STORAGE_KEYS.joinMode)),
    joinRoleIds: parse('joinRoleIds', stored.get(STORAGE_KEYS.joinRoleIds)),
    joinDays: parse('joinDays', stored.get(STORAGE_KEYS.joinDays)),
    joinCanCreateApiKeys: parse(
      'joinCanCreateApiKeys',
      stored.get(STORAGE_KEYS.joinCanCreateApiKeys),
    ),
    apiKeyCommand: parse('apiKeyCommand', stored.get(STORAGE_KEYS.apiKeyCommand)),
    postNames: parse('postNames', stored.get(STORAGE_KEYS.postNames)),
    skipOldDrops: parse('skipOldDrops', stored.get(STORAGE_KEYS.skipOldDrops)),
    weeklyMinPlayers: parse('weeklyMinPlayers', stored.get(STORAGE_KEYS.weeklyMinPlayers)),
    emojis: parse('emojis', stored.get(STORAGE_KEYS.emojis)),
  };
}

/**
 * Stores the given settings and writes `settings.update` to `audit_log` for
 * each one that changed. Role IDs are stored once each, in the order given.
 */
export function updateDiscordSettings(
  db: Queryable,
  patch: UpdateDiscordSettingsRequest,
  { actorUserId, now }: { actorUserId: number | null; now: Date },
): DiscordSettings {
  const current = getDiscordSettings(db);
  const next: { [K in Key]?: DiscordSettings[K] | undefined } = {
    ...patch,
    ...(patch.joinRoleIds ? { joinRoleIds: [...new Set(patch.joinRoleIds)] } : {}),
  };
  const at = now.toISOString();
  for (const key of KEYS) {
    const value = next[key];
    if (value === undefined || JSON.stringify(value) === JSON.stringify(current[key])) continue;
    const storageKey = STORAGE_KEYS[key];
    db.insert(serverSettings)
      .values({ key: storageKey, value: JSON.stringify(value), updatedAt: at })
      .onConflictDoUpdate({
        target: serverSettings.key,
        set: { value: JSON.stringify(value), updatedAt: at },
      })
      .run();
    audit(db, { actorUserId, action: 'settings.update', target: `setting:${storageKey}`, now });
  }
  return getDiscordSettings(db);
}
