import { randomBytes } from 'node:crypto';
import type { DiscordAccount } from '@fireside/shared';
import { eq, lte } from 'drizzle-orm';
import { systemClock, type Clock } from '../auth/api-keys.js';
import { hashToken } from '../auth/tokens.js';
import { audit, userTarget } from '../audit/audit.js';
import type { Db, Queryable } from '../db/index.js';
import { discordLinkCodes, discordLinks, users } from '../db/schema.js';
import type { DiscordNames } from './client.js';

// Links between Discord users and Fireside users (docs/discord.md). A user
// asks for a code in the dashboard, then types it in Discord with
// `/fireside link`; that links the Discord user who typed it. One Discord
// user ↔ one Fireside user. The Discord user ID and names are personal data:
// never logged or written to the audit log (targets are Fireside user IDs).
// The names are kept so the admin can see who owns a user, and refreshed with
// every command that Discord user sends.

/** How long a link code works. */
export const LINK_CODE_TTL_MS = 10 * 60 * 1000;

// 32 letters and digits without I, O, 0 and 1, which are easy to mix up.
// 32 divides 256, so `byte % 32` picks each one equally often.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const CODE_PATTERN = new RegExp(`^[${ALPHABET}]{${String(CODE_LENGTH)}}$`);

/** A new code, shown as `ABCD-EFGH` (40 bits). */
export function newLinkCode(): string {
  const chars = [...randomBytes(CODE_LENGTH)].map((byte) => ALPHABET[byte % 32] ?? '');
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

/**
 * The code as stored (hashed): upper case, without spaces and dashes. `null`
 * when it can't be one of ours, so nothing is looked up.
 */
export function normalizeLinkCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, '');
  return CODE_PATTERN.test(code) ? code : null;
}

export interface LinkStatus {
  /** When the user was linked, or `null`. */
  linkedAt: string | null;
  /** The linked Discord account's names, or `null`. */
  account: DiscordAccount | null;
  /** When the user's unused code stops working, or `null`. */
  codeExpiresAt: string | null;
}

const toAccount = (row: {
  discordUsername: string | null;
  discordDisplayName: string | null;
}): DiscordAccount => ({ username: row.discordUsername, displayName: row.discordDisplayName });

/** The columns that hold `names`, for an insert or update. */
export const nameColumns = (names: DiscordNames | null) => ({
  discordUsername: names?.username ?? null,
  discordDisplayName: names?.displayName ?? null,
});

export function linkStatus(db: Db, userId: number, now: Clock = systemClock): LinkStatus {
  const link = db.select().from(discordLinks).where(eq(discordLinks.userId, userId)).get();
  const code = db.select().from(discordLinkCodes).where(eq(discordLinkCodes.userId, userId)).get();
  const active = code !== undefined && code.expiresAt > now().toISOString();
  return {
    linkedAt: link?.linkedAt ?? null,
    account: link ? toAccount(link) : null,
    codeExpiresAt: active ? code.expiresAt : null,
  };
}

/** Whether any user is linked to a Discord account (for `/about` while the bot is off). */
export function hasDiscordLinks(db: Queryable): boolean {
  return db.select({ userId: discordLinks.userId }).from(discordLinks).limit(1).get() !== undefined;
}

/** The Discord account of every linked user, by Fireside user ID. For admins only. */
export function discordAccounts(db: Queryable): Map<number, DiscordAccount> {
  return new Map(
    db
      .select()
      .from(discordLinks)
      .all()
      .map((row) => [row.userId, toAccount(row)]),
  );
}

/**
 * Stores the names Discord sent with a command from `discordUserId`, if that
 * Discord user is linked. An interaction without names keeps the old ones.
 */
export function refreshDiscordNames(
  db: Queryable,
  discordUserId: string,
  names: DiscordNames | null,
): void {
  if (names === null) return;
  db.update(discordLinks)
    .set(nameColumns(names))
    .where(eq(discordLinks.discordUserId, discordUserId))
    .run();
}

export class AlreadyLinkedError extends Error {
  override name = 'AlreadyLinkedError';
}

/**
 * A new code for `userId`, replacing any older one. The code itself is only
 * returned here, to be shown once. Throws `AlreadyLinkedError` when the user
 * is linked: unlink first.
 */
export function createLinkCode(
  db: Db,
  userId: number,
  now: Clock = systemClock,
): { code: string; expiresAt: string } {
  const at = now();
  const code = newLinkCode();
  const expiresAt = new Date(at.getTime() + LINK_CODE_TTL_MS).toISOString();
  db.transaction((tx) => {
    if (tx.select().from(discordLinks).where(eq(discordLinks.userId, userId)).get()) {
      throw new AlreadyLinkedError('Already linked to a Discord account');
    }
    const values = {
      codeHash: hashToken(normalizeLinkCode(code) ?? ''),
      createdAt: at.toISOString(),
      expiresAt,
    };
    tx.insert(discordLinkCodes)
      .values({ userId, ...values })
      .onConflictDoUpdate({ target: discordLinkCodes.userId, set: values })
      .run();
  });
  return { code, expiresAt };
}

export type LinkResult =
  | { status: 'linked'; userId: number; username: string }
  /** Wrong, used or expired. Counts against the guessing limit. */
  | { status: 'invalid_code' }
  /** This Discord user is linked already (to `username`). */
  | { status: 'discord_user_linked'; username: string }
  /** The code's user got linked in the meantime, or is disabled. */
  | { status: 'user_unavailable' };

/**
 * Uses `input` to link `discordUserId`. The code is used up only when the
 * link is made; one conditional DELETE, so two uses can't both succeed.
 */
export function useLinkCode(
  db: Db,
  input: string,
  discordUserId: string,
  now: Clock = systemClock,
  names: DiscordNames | null = null,
): LinkResult {
  const at = now().toISOString();
  return db.transaction((tx): LinkResult => {
    // Expired codes are of no use to anyone.
    tx.delete(discordLinkCodes).where(lte(discordLinkCodes.expiresAt, at)).run();

    const existing = linkedUser(tx, discordUserId);
    if (existing) return { status: 'discord_user_linked', username: existing.username };

    const code = normalizeLinkCode(input);
    if (code === null) return { status: 'invalid_code' };
    const used = tx
      .delete(discordLinkCodes)
      .where(eq(discordLinkCodes.codeHash, hashToken(code)))
      .returning({ userId: discordLinkCodes.userId })
      .get();
    if (!used) return { status: 'invalid_code' };

    const user = tx.select().from(users).where(eq(users.id, used.userId)).get();
    const taken = tx.select().from(discordLinks).where(eq(discordLinks.userId, used.userId)).get();
    // A missing user (`undefined`) is unavailable too.
    if (user?.disabledAt !== null || taken) return { status: 'user_unavailable' };

    tx.insert(discordLinks)
      .values({ userId: user.id, discordUserId, linkedAt: at, ...nameColumns(names) })
      .run();
    audit(tx, {
      actorUserId: user.id,
      action: 'discord.link',
      target: userTarget(user.id),
      now: new Date(at),
    });
    return { status: 'linked', userId: user.id, username: user.username };
  });
}

/** The Fireside user `discordUserId` is linked to, or `undefined`. */
export function linkedUser(
  db: Queryable,
  discordUserId: string,
): { id: number; username: string; disabled: boolean } | undefined {
  const row = db
    .select({ id: users.id, username: users.username, disabledAt: users.disabledAt })
    .from(discordLinks)
    .innerJoin(users, eq(users.id, discordLinks.userId))
    .where(eq(discordLinks.discordUserId, discordUserId))
    .get();
  return row && { id: row.id, username: row.username, disabled: row.disabledAt !== null };
}

/** Removes the link of `userId`. `false` when there was none. */
export function unlinkUser(db: Db, userId: number, now: Clock = systemClock): boolean {
  return db.transaction((tx) => {
    const removed = tx
      .delete(discordLinks)
      .where(eq(discordLinks.userId, userId))
      .returning({ userId: discordLinks.userId })
      .get();
    if (!removed) return false;
    audit(tx, {
      actorUserId: userId,
      action: 'discord.unlink',
      target: userTarget(userId),
      now: now(),
    });
    return true;
  });
}

/** Removes the link of `discordUserId`. The Fireside user it was linked to, or `null`. */
export function unlinkDiscordUser(
  db: Db,
  discordUserId: string,
  now: Clock = systemClock,
): { username: string } | null {
  const user = linkedUser(db, discordUserId);
  if (!user) return null;
  return unlinkUser(db, user.id, now) ? { username: user.username } : null;
}

/**
 * Links a user who just joined through `/fireside join` to the Discord user
 * who asked, inside the transaction that creates the user. Skipped (returns
 * `false`) when that Discord user was linked to someone else in the meantime.
 */
export function linkJoinedUser(
  tx: Queryable,
  discordUserId: string,
  userId: number,
  now: Date,
  names: DiscordNames | null,
): boolean {
  const taken = tx
    .select({ userId: discordLinks.userId })
    .from(discordLinks)
    .where(eq(discordLinks.discordUserId, discordUserId))
    .get();
  if (taken) return false;
  tx.insert(discordLinks)
    .values({ userId, discordUserId, linkedAt: now.toISOString(), ...nameColumns(names) })
    .run();
  audit(tx, { actorUserId: userId, action: 'discord.link', target: userTarget(userId), now });
  return true;
}
