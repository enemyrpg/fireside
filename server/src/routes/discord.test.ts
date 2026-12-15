import { Writable } from 'node:stream';
import {
  discordLinkCodeResponseSchema,
  discordLinkStatusResponseSchema,
  errorResponseSchema,
} from '@fireside/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { Database } from '../db/index.js';
import { auditLog, discordLinks } from '../db/schema.js';
import { useLinkCode } from '../discord/links.js';
import { testConfig, testDatabase } from '../test-utils.js';
import { FIRST_USER_ID } from '../users/users.js';

// Settings → Profile → Discord (contract 1.45.0, docs/discord.md).

const HOST = 'localhost:3100';
const ORIGIN = `http://${HOST}`;
// Built, so no Discord-shaped ID sits in the source (secret scanning).
const GUILD = '1'.repeat(18);
const DISCORD_USER = '3'.repeat(18);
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
  const send = (method: 'GET' | 'POST' | 'DELETE', url: string) =>
    server.inject({
      method,
      url: `/api/v1/auth/discord${url}`,
      headers: { host: HOST, ...(method === 'GET' ? {} : { origin: ORIGIN }) },
    });
  const status = async () => discordLinkStatusResponseSchema.parse((await send('GET', '')).json());
  return { db: database.db, logs, send, status };
}

describe('Discord link routes', () => {
  it('make a code, show it as pending, and never log it', async () => {
    const { send, status, logs } = start(true);
    expect(await status()).toEqual({ enabled: true, linkedAt: null, codeExpiresAt: null });
    const response = await send('POST', '/link-code');
    expect(response.statusCode).toBe(200);
    const { code, expiresAt } = discordLinkCodeResponseSchema.parse(response.json());
    expect(expiresAt).toBe('2026-12-15T12:10:00.000Z');
    expect(await status()).toEqual({ enabled: true, linkedAt: null, codeExpiresAt: expiresAt });
    expect(logs.join('')).not.toContain(code);
    expect(logs.join('')).not.toContain(code.replace('-', ''));
  });

  it('show the link, refuse a new code while linked, and unlink', async () => {
    const { db, send, status } = start(true);
    const { code } = discordLinkCodeResponseSchema.parse((await send('POST', '/link-code')).json());
    expect(useLinkCode(db, code, DISCORD_USER, () => NOW).status).toBe('linked');
    expect(await status()).toEqual({
      enabled: true,
      linkedAt: NOW.toISOString(),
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
    expect(await status()).toEqual({ enabled: false, linkedAt: null, codeExpiresAt: null });
    expect((await send('POST', '/link-code')).statusCode).toBe(409);
    db.insert(discordLinks)
      .values({ userId: FIRST_USER_ID, discordUserId: DISCORD_USER, linkedAt: NOW.toISOString() })
      .run();
    expect((await send('DELETE', '/link')).statusCode).toBe(204);
    expect(db.select().from(discordLinks).all()).toEqual([]);
  });
});
