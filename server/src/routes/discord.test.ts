import { Writable } from 'node:stream';
import {
  adminDiscordResponseSchema,
  discordPostsResponseSchema,
  discordLinkCodeResponseSchema,
  discordLinkStatusResponseSchema,
  errorResponseSchema,
} from '@fireside/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { Database } from '../db/index.js';
import { accountIds, auditLog, discordLinks } from '../db/schema.js';
import { useLinkCode } from '../discord/links.js';
import { testConfig, testDatabase } from '../test-utils.js';
import { FIRST_USER_ID } from '../users/users.js';

// Settings → Profile → Discord (contract 1.45.0, docs/discord.md).

const HOST = 'localhost:3100';
const ORIGIN = `http://${HOST}`;
// Built, so no Discord-shaped ID sits in the source (secret scanning).
const GUILD = '1'.repeat(18);
const DISCORD_USER = '3'.repeat(18);
const ROLE = '1'.repeat(17);
const NOW = new Date('2026-12-15T12:00:00.000Z');

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function start(enabled: boolean) {
  const database: Database = testDatabase();
  const logs: string[] = [];
  app = buildApp({
    db: database,
    config: testConfig({
      LOG_LEVEL: 'info',
      DISCORD_ENABLED: String(enabled),
      ...(enabled ? { DISCORD_GUILD_ID: GUILD } : {}),
    }),
    logStream: new Writable({
      write(chunk: Buffer, _encoding, callback) {
        logs.push(chunk.toString());
        callback();
      },
    }),
    dashboard: { now: () => NOW },
  });
  const server = app;
  const send = (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    base = '/api/v1/auth/discord',
    payload?: object,
  ) =>
    server.inject({
      method,
      url: `${base}${url}`,
      headers: { host: HOST, ...(method === 'GET' ? {} : { origin: ORIGIN }) },
      ...(payload === undefined ? {} : { payload }),
    });
  const status = async () => discordLinkStatusResponseSchema.parse((await send('GET', '')).json());
  return { db: database.db, logs, send, status };
}

describe('Discord link routes', () => {
  it('make a code, show it as pending, and never log it', async () => {
    const { send, status, logs } = start(true);
    expect(await status()).toEqual({
      enabled: true,
      linkedAt: null,
      account: null,
      codeExpiresAt: null,
    });
    const response = await send('POST', '/link-code');
    expect(response.statusCode).toBe(200);
    const { code, expiresAt } = discordLinkCodeResponseSchema.parse(response.json());
    expect(expiresAt).toBe('2026-12-15T12:10:00.000Z');
    expect(await status()).toEqual({
      enabled: true,
      linkedAt: null,
      account: null,
      codeExpiresAt: expiresAt,
    });
    expect(logs.join('')).not.toContain(code);
    expect(logs.join('')).not.toContain(code.replace('-', ''));
  });

  it('show the link, refuse a new code while linked, and unlink', async () => {
    const { db, send, status } = start(true);
    const { code } = discordLinkCodeResponseSchema.parse((await send('POST', '/link-code')).json());
    const names = { username: 'ola.nordmann', displayName: 'Ola' };
    expect(useLinkCode(db, code, DISCORD_USER, () => NOW, names).status).toBe('linked');
    // The user sees the names the admin sees.
    expect(await status()).toEqual({
      enabled: true,
      linkedAt: NOW.toISOString(),
      account: names,
      codeExpiresAt: null,
    });
    // The Discord user ID is never sent to the dashboard.
    expect(JSON.stringify(await status())).not.toContain(DISCORD_USER);

    const again = await send('POST', '/link-code');
    expect(again.statusCode).toBe(409);
    expect(errorResponseSchema.parse(again.json()).error.message).toBe(
      'Already linked to a Discord account',
    );

    expect((await send('DELETE', '/link')).statusCode).toBe(204);
    expect(db.select().from(discordLinks).all()).toEqual([]);
    expect(
      db
        .select({ action: auditLog.action })
        .from(auditLog)
        .all()
        .map(({ action }) => action)
        .filter((action) => action.startsWith('discord.')),
    ).toEqual(['discord.link', 'discord.unlink']);
    // Nothing left to unlink: still 204.
    expect((await send('DELETE', '/link')).statusCode).toBe(204);
  });

  it('make no codes with the bot off, but still unlink', async () => {
    const { db, send, status } = start(false);
    expect(await status()).toEqual({
      enabled: false,
      linkedAt: null,
      account: null,
      codeExpiresAt: null,
    });
    expect((await send('POST', '/link-code')).statusCode).toBe(409);
    db.insert(discordLinks)
      .values({ userId: FIRST_USER_ID, discordUserId: DISCORD_USER, linkedAt: NOW.toISOString() })
      .run();
    expect((await send('DELETE', '/link')).statusCode).toBe(204);
    expect(db.select().from(discordLinks).all()).toEqual([]);
  });

  it('show the admin the settings and save changes, with an audit row each', async () => {
    const { db, send } = start(false);
    const admin = async () =>
      adminDiscordResponseSchema.parse((await send('GET', '', '/api/v1/admin/discord')).json());
    expect(await admin()).toEqual({
      enabled: false,
      connection: 'off',
      lastError: null,
      lastErrorAt: null,
      // Local mode: no invites.
      joinAvailable: false,
      settings: {
        joinMode: 'roles',
        joinRoleIds: [],
        joinDays: 1,
        joinCanCreateApiKeys: true,
        apiKeyCommand: false,
        postNames: 'osrs',
        skipOldDrops: true,
        weeklyMinPlayers: 3,
        emojis: true,
      },
      routes: [],
      outbox: { waiting: 0, lastError: null, lastErrorAt: null },
      weekly: null,
      emojiCount: 0,
    });
    const changed = await send('PATCH', '', '/api/v1/admin/discord', {
      joinMode: 'everyone',
      joinRoleIds: [ROLE, ROLE],
      joinDays: 7,
      apiKeyCommand: true,
      postNames: 'both',
      skipOldDrops: false,
      weeklyMinPlayers: 5,
      emojis: false,
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(adminDiscordResponseSchema.parse(changed.json()).settings).toEqual({
      joinMode: 'everyone',
      joinRoleIds: [ROLE],
      joinDays: 7,
      joinCanCreateApiKeys: true,
      apiKeyCommand: true,
      postNames: 'both',
      skipOldDrops: false,
      weeklyMinPlayers: 5,
      emojis: false,
    });
    expect(
      db
        .select({ action: auditLog.action, target: auditLog.target })
        .from(auditLog)
        .all()
        .filter(({ action }) => action === 'settings.update'),
    ).toEqual([
      { action: 'settings.update', target: 'setting:discord_join_mode' },
      { action: 'settings.update', target: 'setting:discord_join_role_ids' },
      { action: 'settings.update', target: 'setting:discord_join_days' },
      { action: 'settings.update', target: 'setting:discord_api_key_command' },
      { action: 'settings.update', target: 'setting:discord_post_names' },
      { action: 'settings.update', target: 'setting:discord_skip_old_drops' },
      { action: 'settings.update', target: 'setting:discord_weekly_min_players' },
      { action: 'settings.update', target: 'setting:discord_emojis' },
    ]);
    expect((await send('PATCH', '', '/api/v1/admin/discord', {})).statusCode).toBe(400);
    expect((await send('PATCH', '', '/api/v1/admin/discord', { joinDays: 8 })).statusCode).toBe(
      400,
    );
  });

  it('let a user turn posts on and off for their own accounts only', async () => {
    const { db, send } = start(true);
    const own = db
      .insert(accountIds)
      .values({ userId: FIRST_USER_ID, accountHash: 'own' })
      .returning({ id: accountIds.id })
      .get().id;
    const posts = async () =>
      discordPostsResponseSchema.parse((await send('GET', '/posts')).json());
    expect(await posts()).toEqual({
      available: false,
      sharing: { routes: [], postNames: 'osrs', skipOldDrops: true, weeklyMinPlayers: 3 },
      accounts: [{ accountId: own, name: null, enabled: false, weekly: false }],
    });
    const on = await send('PUT', `/posts/${String(own)}`, '/api/v1/auth/discord', {
      enabled: true,
    });
    expect(on.statusCode, on.body).toBe(200);
    expect(discordPostsResponseSchema.parse(on.json()).accounts[0]?.enabled).toBe(true);
    expect(
      (await send('PUT', '/posts/999', '/api/v1/auth/discord', { enabled: true })).statusCode,
    ).toBe(404);
    expect(
      (await send('PUT', `/posts/${String(own)}`, '/api/v1/auth/discord', {})).statusCode,
    ).toBe(400);
    // The weekly summary needs posts on.
    const weekly = await send('PUT', `/posts/${String(own)}`, '/api/v1/auth/discord', {
      weekly: true,
    });
    expect(discordPostsResponseSchema.parse(weekly.json()).accounts[0]).toMatchObject({
      enabled: true,
      weekly: true,
    });
    const off = await send('PUT', `/posts/${String(own)}`, '/api/v1/auth/discord', {
      enabled: false,
    });
    expect(discordPostsResponseSchema.parse(off.json()).accounts[0]).toMatchObject({
      enabled: false,
      weekly: false,
    });
    expect(
      (
        await send('PUT', `/posts/${String(own)}`, '/api/v1/auth/discord', {
          weekly: true,
        })
      ).statusCode,
    ).toBe(409);
    expect(
      db
        .select({ action: auditLog.action, target: auditLog.target })
        .from(auditLog)
        .all()
        .filter(({ action }) => action === 'discord.posts.update'),
    ).toEqual(
      Array.from({ length: 3 }, () => ({
        action: 'discord.posts.update',
        target: `account:${String(own)}`,
      })),
    );
  });
});
