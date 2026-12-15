import { invitesResponseSchema } from '@fireside/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../db/index.js';
import { auditLog, discordLinks, invites } from '../db/schema.js';
import { testDatabase } from '../test-utils.js';
import { MAX_ACTIVE_INVITES } from '../users/invites.js';
import { loginApp, PASSWORD, START, type LoginApp } from '../users/testing.js';
import { findUserByUsername } from '../users/users.js';
import { clearInactiveDiscordUsers, createDiscordInvite } from './join.js';
import { linkedUser } from './links.js';
import { updateDiscordSettings } from './settings.js';

// `/fireside join` from the database's side: who may get an invite, one per
// Discord user, and the link to the new user when it is used
// (docs/discord.md).

const ROLE = '10000000000000001';
const ASKER = '30000000000000003';
const OTHER = '40000000000000004';
const DAY = 24 * 60 * 60 * 1000;

describe('Discord invites', () => {
  let database: Database;
  let t: LoginApp & { adminToken: string };
  const now = () => new Date(t.clock.now);
  const join = (discordUserId = ASKER, memberRoleIds = [ROLE], maxUsers: number | null = null) =>
    createDiscordInvite(database.db, {
      discordUserId,
      names: { username: `user.${discordUserId}`, displayName: null },
      memberRoleIds,
      maxUsers,
      now: now(),
    });
  const accept = (token: string, username = 'ola') =>
    t.send('POST', '/api/v1/auth/invite/accept', {
      payload: { token, username, password: PASSWORD },
    });

  beforeEach(async () => {
    database = testDatabase();
    t = await loginApp(database);
    updateDiscordSettings(
      database.db,
      { joinRoleIds: [ROLE], joinDays: 3, joinCanCreateApiKeys: false },
      { actorUserId: 1, now: new Date(START) },
    );
  });
  afterEach(() => t.app.close());

  it("uses the admin's duration and key permission, and audits with no actor", () => {
    const result = join();
    expect(result).toMatchObject({ status: 'created', replaced: false });
    if (result.status !== 'created') return;
    expect(result.expiresAt).toBe(new Date(START + 3 * DAY).toISOString());
    const [row] = database.db.select().from(invites).all();
    expect(row).toMatchObject({ canCreateApiKeys: false, role: 'member', via: 'discord' });
    expect(
      database.db
        .select({ actor: auditLog.actorUserId, action: auditLog.action })
        .from(auditLog)
        .all()
        .filter(({ action }) => action.startsWith('invite.')),
    ).toEqual([{ actor: null, action: 'invite.create' }]);
  });

  it('links the new user to the Discord user who asked, and forgets the ID on the invite', async () => {
    const result = join();
    if (result.status !== 'created') throw new Error(result.status);
    const response = await accept(result.token);
    expect(response.statusCode, response.body).toBe(201);
    const user = findUserByUsername(database.db, 'ola');
    expect(linkedUser(database.db, ASKER)?.username).toBe('ola');
    // The names asked with go to the link, so the admin sees who owns the user.
    expect(database.db.select().from(discordLinks).all()[0]).toMatchObject({
      discordUsername: `user.${ASKER}`,
      discordDisplayName: null,
    });
    expect(user?.canCreateApiKeys).toBe(false);
    expect(database.db.select().from(invites).all()[0]).toMatchObject({
      discordUserId: null,
      discordUsername: null,
      discordDisplayName: null,
    });

    // The admin sees it as made through Discord.
    const list = await t.send('GET', '/api/v1/invites', { token: t.adminToken });
    const [listed] = invitesResponseSchema.parse(list.json()).invites;
    expect(listed).toMatchObject({
      type: 'invite',
      via: 'discord',
      createdBy: null,
      status: 'used',
    });
  });

  it('makes the user without a link when that Discord user was linked in the meantime', async () => {
    const result = join();
    if (result.status !== 'created') throw new Error(result.status);
    database.db
      .insert(discordLinks)
      .values({ userId: 1, discordUserId: ASKER, linkedAt: now().toISOString() })
      .run();
    expect((await accept(result.token)).statusCode).toBe(201);
    expect(linkedUser(database.db, ASKER)?.username).toBe('admin');
    expect(database.db.select().from(discordLinks).all()).toHaveLength(1);
  });

  it('keeps one active invite per Discord user and forgets IDs on old ones', () => {
    join();
    const second = join();
    expect(second).toMatchObject({ status: 'created', replaced: true });
    join(OTHER);
    // The other's invite expires; the next invite clears its Discord user ID.
    t.clock.now += 3 * DAY + 1;
    join();
    const rows = database.db.select().from(invites).all();
    expect(
      rows.filter((row) => row.discordUserId !== null).map((row) => row.discordUserId),
    ).toEqual([ASKER]);
  });

  it('forgets the Discord user ID when the admin revokes the invite, or it expires', async () => {
    const first = join(ASKER);
    join(OTHER);
    if (first.status !== 'created') throw new Error(first.status);
    const [revoked] = database.db.select().from(invites).all();
    if (!revoked) throw new Error('no invite');
    const response = await t.send('DELETE', `/api/v1/invites/${revoked.id}`, {
      token: t.adminToken,
    });
    expect(response.statusCode, response.body).toBe(204);
    const ids = () =>
      database.db
        .select({
          id: invites.discordUserId,
          username: invites.discordUsername,
          displayName: invites.discordDisplayName,
        })
        .from(invites)
        .all()
        .map(({ id, username, displayName }) => id ?? username ?? displayName);
    expect(ids()).toEqual([null, OTHER]);

    expect(clearInactiveDiscordUsers(database.db, new Date(START + 3 * DAY - 1))).toBe(0);
    expect(clearInactiveDiscordUsers(database.db, new Date(START + 3 * DAY))).toBe(1);
    expect(ids()).toEqual([null, null]);
  });

  it('respects MAX_USERS and the limit on active invites', () => {
    expect(join(ASKER, [ROLE], 1)).toEqual({ status: 'user_limit' });
    for (let i = 0; i < MAX_ACTIVE_INVITES; i += 1) {
      expect(join(String(50_000_000_000_000_000n + BigInt(i))).status).toBe('created');
    }
    expect(join()).toEqual({ status: 'too_many_invites' });
    // Replacing one's own invite doesn't need room.
    expect(join('50000000000000000').status).toBe('created');
  });
});
