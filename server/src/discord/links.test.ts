import { describe, expect, it } from 'vitest';
import { auditLog, discordLinkCodes, users } from '../db/schema.js';
import { testDatabase } from '../test-utils.js';
import { createUser, FIRST_USER_ID } from '../users/users.js';
import {
  AlreadyLinkedError,
  createLinkCode,
  LINK_CODE_TTL_MS,
  linkedUser,
  linkStatus,
  newLinkCode,
  normalizeLinkCode,
  unlinkDiscordUser,
  unlinkUser,
  useLinkCode,
} from './links.js';

const T0 = new Date('2026-12-15T12:00:00.000Z');
const at = (ms: number) => () => new Date(T0.getTime() + ms);
const DISCORD_A = '111111111111111111';
const DISCORD_B = '222222222222222222';

function setup() {
  const database = testDatabase();
  const db = database.db;
  const second = createUser(db, 'ola', { role: 'member', now: T0 });
  return { db, first: FIRST_USER_ID, second };
}

describe('link codes', () => {
  it('look like ABCD-EFGH, without I, O, 0 or 1', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(newLinkCode()).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    }
  });

  it('are not repeated', () => {
    const codes = new Set(Array.from({ length: 1000 }, () => newLinkCode()));
    expect(codes.size).toBe(1000);
  });

  it.each([
    ['ABCD-EFGH', 'ABCDEFGH'],
    ['abcd-efgh', 'ABCDEFGH'],
    [' abcd efgh ', 'ABCDEFGH'],
    ['ABCDEFGH', 'ABCDEFGH'],
  ])('normalise %j', (input, code) => {
    expect(normalizeLinkCode(input)).toBe(code);
  });

  it.each(['', 'ABCD-EFG', 'ABCD-EFGHJ', 'ABCD-EFG1', 'ABCD-EFGO', 'ABCD_EFGH'])(
    'refuse %j without a lookup',
    (input) => {
      expect(normalizeLinkCode(input)).toBeNull();
    },
  );

  it('are stored only as a hash, one per user', () => {
    const { db, first } = setup();
    const one = createLinkCode(db, first, at(0));
    const two = createLinkCode(db, first, at(1000));
    const rows = db.select().from(discordLinkCodes).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain(two.code.replace('-', ''));
    expect(two.expiresAt).toBe(new Date(T0.getTime() + 1000 + LINK_CODE_TTL_MS).toISOString());
    // The older code no longer works.
    expect(useLinkCode(db, one.code, DISCORD_A, at(2000))).toEqual({ status: 'invalid_code' });
  });
});

describe('linking', () => {
  it('links the Discord user to the user who made the code, and uses the code up', () => {
    const { db, second } = setup();
    const { code } = createLinkCode(db, second, at(0));
    expect(linkStatus(db, second, at(0)).codeExpiresAt).not.toBeNull();

    expect(useLinkCode(db, code.toLowerCase(), DISCORD_A, at(60_000))).toEqual({
      status: 'linked',
      userId: second,
      username: 'ola',
    });
    expect(linkedUser(db, DISCORD_A)).toEqual({ id: second, username: 'ola', disabled: false });
    expect(linkStatus(db, second, at(60_000))).toEqual({
      linkedAt: new Date(T0.getTime() + 60_000).toISOString(),
      account: { username: null, displayName: null },
      codeExpiresAt: null,
    });
    // Used once only.
    expect(useLinkCode(db, code, DISCORD_B, at(61_000))).toEqual({ status: 'invalid_code' });
  });

  it('writes the audit log without the Discord ID', () => {
    const { db, second } = setup();
    const { code } = createLinkCode(db, second, at(0));
    useLinkCode(db, code, DISCORD_A, at(0));
    unlinkUser(db, second, at(1000));
    const entries = db.select().from(auditLog).all();
    expect(entries.map(({ action, target }) => [action, target])).toEqual([
      ['discord.link', `user:${String(second)}`],
      ['discord.unlink', `user:${String(second)}`],
    ]);
    expect(JSON.stringify(entries)).not.toContain(DISCORD_A);
  });

  it('refuses an expired code', () => {
    const { db, first } = setup();
    const { code } = createLinkCode(db, first, at(0));
    expect(useLinkCode(db, code, DISCORD_A, at(LINK_CODE_TTL_MS))).toEqual({
      status: 'invalid_code',
    });
    expect(linkStatus(db, first, at(LINK_CODE_TTL_MS)).codeExpiresAt).toBeNull();
  });

  it('refuses a Discord user who is linked already, and keeps the code', () => {
    const { db, first, second } = setup();
    useLinkCode(db, createLinkCode(db, first, at(0)).code, DISCORD_A, at(0));
    const { code } = createLinkCode(db, second, at(0));
    expect(useLinkCode(db, code, DISCORD_A, at(0))).toEqual({
      status: 'discord_user_linked',
      username: 'admin',
    });
    expect(useLinkCode(db, code, DISCORD_B, at(0))).toMatchObject({ status: 'linked' });
  });

  it('refuses a code from a disabled user', () => {
    const { db, second } = setup();
    const { code } = createLinkCode(db, second, at(0));
    db.update(users).set({ disabledAt: T0.toISOString() }).run();
    expect(useLinkCode(db, code, DISCORD_A, at(0))).toEqual({ status: 'user_unavailable' });
    expect(linkedUser(db, DISCORD_A)).toBeUndefined();
  });

  it('makes no new code for a linked user', () => {
    const { db, first } = setup();
    useLinkCode(db, createLinkCode(db, first, at(0)).code, DISCORD_A, at(0));
    expect(() => createLinkCode(db, first, at(0))).toThrow(AlreadyLinkedError);
  });

  it('unlinks from Discord or from the dashboard', () => {
    const { db, first, second } = setup();
    useLinkCode(db, createLinkCode(db, first, at(0)).code, DISCORD_A, at(0));
    useLinkCode(db, createLinkCode(db, second, at(0)).code, DISCORD_B, at(0));
    expect(unlinkDiscordUser(db, DISCORD_A, at(0))).toEqual({ username: 'admin' });
    expect(unlinkDiscordUser(db, DISCORD_A, at(0))).toBeNull();
    expect(unlinkUser(db, second, at(0))).toBe(true);
    expect(unlinkUser(db, second, at(0))).toBe(false);
    expect(linkedUser(db, DISCORD_B)).toBeUndefined();
  });
});
