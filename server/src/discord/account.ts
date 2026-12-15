import { createApiKey, InvalidKeyNameError, KeyLimitError, ownKey } from '../auth/api-keys.js';
import { audit, userTarget } from '../audit/audit.js';
import type { Db } from '../db/index.js';
import { users, type UserRow } from '../db/schema.js';
import { createPasswordReset, type IdSource } from '../users/invites.js';
import { twoFactorEnabled } from '../users/two-factor.js';
import { anyPasswordSet } from '../users/users.js';
import { eq } from 'drizzle-orm';
import { linkedUser } from './links.js';
import { getDiscordSettings } from './settings.js';

// `/fireside reset-password` and `/fireside api-key` (docs/discord.md): a
// linked user gets a reset link or an API key for their own user, never for
// anyone else. Everything is checked here, on every call.

/** How long a reset link from Discord works: shorter than the dashboard's 24 hours. */
export const DISCORD_RESET_TTL_MS = 60 * 60 * 1000;

/** Why a linked Discord user can't use an account command. */
export type AccountRefusal =
  | { status: 'not_linked' }
  /** The linked user is deactivated. */
  | { status: 'disabled' };

/** The active user `discordUserId` is linked to, or why there is none. */
function linkedActiveUser(
  db: Db,
  discordUserId: string,
): { status: 'ok'; user: UserRow } | AccountRefusal {
  const linked = linkedUser(db, discordUserId);
  if (!linked) return { status: 'not_linked' };
  const user = db.select().from(users).where(eq(users.id, linked.id)).get();
  if (!user) return { status: 'not_linked' };
  if (user.disabledAt !== null) return { status: 'disabled' };
  return { status: 'ok', user };
}

export type ResetResult =
  | {
      status: 'created';
      username: string;
      token: string;
      expiresAt: string;
      replaced: boolean;
      twoFactor: boolean;
    }
  | AccountRefusal
  /** Without two-factor authentication a reset link would be enough to take over an admin. */
  | { status: 'admin_without_two_factor' };

/**
 * A password reset link for the user `discordUserId` is linked to, valid for
 * an hour. It replaces their earlier link. With two-factor authentication on,
 * the link asks for a code, as one from the dashboard does.
 */
export function discordPasswordReset(
  db: Db,
  { discordUserId, now, ...ids }: IdSource & { discordUserId: string; now: Date },
): ResetResult {
  const found = linkedActiveUser(db, discordUserId);
  if (found.status !== 'ok') return found;
  const { user } = found;
  const twoFactor = twoFactorEnabled(user);
  if (user.role === 'admin' && !twoFactor) return { status: 'admin_without_two_factor' };
  const { row, token, revoked } = createPasswordReset(db, {
    createdBy: user.id,
    targetUserId: user.id,
    now,
    ttlMs: DISCORD_RESET_TTL_MS,
    via: 'discord',
    ...ids,
  });
  if (revoked.length > 0) {
    audit(db, {
      actorUserId: user.id,
      action: 'password_reset.revoke',
      target: userTarget(user.id),
      now,
    });
  }
  audit(db, {
    actorUserId: user.id,
    action: 'password_reset.create',
    target: userTarget(user.id),
    now,
  });
  return {
    status: 'created',
    username: user.username,
    token,
    expiresAt: row.expiresAt,
    replaced: revoked.length > 0,
    twoFactor,
  };
}

export type ApiKeyRefusal =
  | AccountRefusal
  /** The admin hasn't turned `/fireside api-key` on. */
  | { status: 'off' }
  /** The user may not create keys. */
  | { status: 'not_allowed' };

/** Whether `discordUserId` may use `/fireside api-key` now: `null`, or why not. */
export function apiKeyRefusal(db: Db, discordUserId: string): ApiKeyRefusal | null {
  if (!getDiscordSettings(db).apiKeyCommand) return { status: 'off' };
  const found = linkedActiveUser(db, discordUserId);
  if (found.status !== 'ok') return found;
  // As in the dashboard: the permission only applies in login mode.
  if (anyPasswordSet(db) && !found.user.canCreateApiKeys) return { status: 'not_allowed' };
  return null;
}

export type ApiKeyResult =
  | { status: 'created'; name: string; key: string }
  | ApiKeyRefusal
  /** The name can't be stored; `message` says why. */
  | { status: 'invalid_name'; message: string }
  /** The user has the most active keys allowed; `message` says so. */
  | { status: 'too_many_keys'; message: string };

/**
 * An API key named `name` for the user `discordUserId` is linked to. Checked
 * again here, because the form can be sent long after it was opened.
 */
export function discordApiKey(
  db: Db,
  { discordUserId, name, now }: { discordUserId: string; name: string; now: Date },
): ApiKeyResult {
  const refusal = apiKeyRefusal(db, discordUserId);
  if (refusal) return refusal;
  const user = linkedUser(db, discordUserId);
  if (!user) return { status: 'not_linked' };
  try {
    const created = createApiKey(db, ownKey(user.id), name, now);
    return { status: 'created', name: created.name, key: created.key };
  } catch (error) {
    if (error instanceof InvalidKeyNameError)
      return { status: 'invalid_name', message: error.message };
    if (error instanceof KeyLimitError) return { status: 'too_many_keys', message: error.message };
    throw error;
  }
}
