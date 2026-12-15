import { and, eq, gt, isNotNull, isNull, lte, or } from 'drizzle-orm';
import { audit, inviteTarget } from '../audit/audit.js';
import type { Db, Queryable } from '../db/index.js';
import { invites } from '../db/schema.js';
import {
  activeInviteCount,
  insertInvite,
  MAX_ACTIVE_INVITES,
  type IdSource,
} from '../users/invites.js';
import { countUsers } from '../users/users.js';
import type { DiscordNames } from './client.js';
import { linkedUser, nameColumns } from './links.js';
import { getDiscordSettings } from './settings.js';

// `/fireside join` (docs/discord.md): an invite only for the Discord user who
// asks. The new user is linked to that Discord user when the invite is used
// (routes/invites.ts). Everything is checked here, on every call: the bot's
// command permissions in Discord can hide the command, but aren't relied on.

const DAY_MS = 24 * 60 * 60 * 1000;

/** Clears the Discord user an invite was for, and their names. */
export const NO_DISCORD_USER = {
  discordUserId: null,
  discordUsername: null,
  discordDisplayName: null,
} as const;

export type JoinResult =
  | { status: 'created'; token: string; expiresAt: string; replaced: boolean }
  /** This Discord user already has a user. */
  | { status: 'already_linked'; username: string }
  /** `roles` mode, and the admin hasn't chosen any role yet. */
  | { status: 'no_roles_chosen' }
  | { status: 'missing_role' }
  | { status: 'too_many_invites' }
  | { status: 'user_limit' };

export interface JoinRequest extends IdSource {
  discordUserId: string;
  /** That Discord user's names, kept with the invite for the link. */
  names: DiscordNames | null;
  /** The roles Discord sent with the command. */
  memberRoleIds: readonly string[];
  /** `MAX_USERS`, or `null`. */
  maxUsers: number | null;
  now: Date;
}

/**
 * Makes a Discord invite for `discordUserId`, member role, with the admin's
 * duration and key permission. An active one it already has is revoked: at
 * most one each. Discord user IDs on invites that are no longer active are
 * cleared on the way. Returns the token once; only its hash is stored.
 */
export function createDiscordInvite(
  db: Db,
  { discordUserId, names, memberRoleIds, maxUsers, now, ...ids }: JoinRequest,
): JoinResult {
  return db.transaction(
    (tx): JoinResult => {
      const settings = getDiscordSettings(tx);
      const user = linkedUser(tx, discordUserId);
      if (user) return { status: 'already_linked', username: user.username };
      if (settings.joinMode === 'roles') {
        if (settings.joinRoleIds.length === 0) return { status: 'no_roles_chosen' };
        if (!settings.joinRoleIds.some((id) => memberRoleIds.includes(id))) {
          return { status: 'missing_role' };
        }
      }

      const at = now.toISOString();
      const active = and(
        isNull(invites.usedAt),
        isNull(invites.revokedAt),
        gt(invites.expiresAt, at),
      );
      const own = and(eq(invites.via, 'discord'), eq(invites.discordUserId, discordUserId), active);
      const hasOwn = tx.select({ id: invites.id }).from(invites).where(own).get() !== undefined;
      // The one it replaces doesn't count.
      if (activeInviteCount(tx, now) - (hasOwn ? 1 : 0) >= MAX_ACTIVE_INVITES) {
        return { status: 'too_many_invites' };
      }
      if (maxUsers !== null && countUsers(tx) >= maxUsers) return { status: 'user_limit' };

      const replaced = tx
        .update(invites)
        .set({ revokedAt: at, revokedBy: null, ...NO_DISCORD_USER })
        .where(own)
        .returning({ id: invites.id })
        .all();
      for (const { id } of replaced) {
        audit(tx, { actorUserId: null, action: 'invite.revoke', target: inviteTarget(id), now });
      }
      clearInactiveDiscordUsers(tx, now);

      const { row, token } = insertInvite(
        tx,
        {
          type: 'invite',
          via: 'discord',
          discordUserId,
          ...nameColumns(names),
          label: null,
          createdBy: null,
          createdAt: at,
          expiresAt: new Date(now.getTime() + settings.joinDays * DAY_MS).toISOString(),
          role: 'member',
          canCreateApiKeys: settings.joinCanCreateApiKeys,
        },
        ids,
      );
      audit(tx, { actorUserId: null, action: 'invite.create', target: inviteTarget(row.id), now });
      return { status: 'created', token, expiresAt: row.expiresAt, replaced: replaced.length > 0 };
    },
    { behavior: 'immediate' },
  );
}

/**
 * Clears the Discord user ID and names on invites that are no longer active:
 * they are only kept so the new user can be linked
 * (docs/data-collected.md#discord). Used, replaced and revoked invites clear
 * them themselves; this catches expired ones, when someone asks for a link and
 * when the server starts. Returns how
 * many were cleared.
 */
export function clearInactiveDiscordUsers(db: Queryable, now: Date): number {
  const at = now.toISOString();
  return db
    .update(invites)
    .set(NO_DISCORD_USER)
    .where(
      and(
        isNotNull(invites.discordUserId),
        or(isNotNull(invites.usedAt), isNotNull(invites.revokedAt), lte(invites.expiresAt, at)),
      ),
    )
    .run().changes;
}
