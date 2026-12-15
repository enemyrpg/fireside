import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { testConfig, testDatabase } from '../test-utils.js';
import {
  adminDiscordResponseSchema,
  discordChannelsResponseSchema,
  discordRolesResponseSchema,
  errorResponseSchema,
} from '@fireside/shared';
import type { ChannelPost, DiscordClient, DiscordClientEvents } from './client.js';

// The bot inside the server: started on listen, stopped on close, and never
// in the way of the rest of the server.

const GUILD = '123456789012345678';
const TOKEN = 'test-token-that-must-never-be-logged';

function fakeClient(overrides: Partial<DiscordClient> = {}): DiscordClient {
  return {
    fetchApplicationId: () => Promise.resolve('111111111111111111'),
    setGuildCommands: () => Promise.resolve(),
    connect: () => Promise.resolve(),
    showForm: () => Promise.resolve(),
    replyPrivately: () => Promise.resolve(),
    deleteAnswer: () => Promise.resolve(),
    deletePressedMessage: () => Promise.resolve(),
    updatePressedMessage: () => Promise.resolve(),
    suggest: () => Promise.resolve(),
    fetchTextChannels: () => Promise.resolve([]),
    postMessage: () => Promise.resolve(),
    createEmoji: () => Promise.resolve('222222222222222222'),
    deleteEmoji: () => Promise.resolve(),
    leaveGuild: () => Promise.resolve(),
    fetchServer: () => Promise.resolve({ name: 'Clan chat', roles: [] }),
    destroy: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

function start(env: Record<string, string>, client: DiscordClient) {
  let logs = '';
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logs += chunk.toString();
      done();
    },
  });
  const captured: { events?: DiscordClientEvents } = {};
  const createClient = vi.fn((_token: string, events: DiscordClientEvents) => {
    captured.events = events;
    return client;
  });
  const app = buildApp({
    config: testConfig({ LOG_LEVEL: 'info', BACKUP_ENABLED: 'false', ...env }),
    db: testDatabase(),
    jobs: true,
    logStream,
    discord: { createClient, readToken: () => ({ ok: true, token: TOKEN }) },
  });
  return { app, createClient, logs: () => logs, captured };
}

describe('the Discord bot in the server', () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it('is not created when DISCORD_ENABLED is off', async () => {
    const { app, createClient } = start({}, fakeClient());
    close = () => app.close();
    await app.listen({ host: '127.0.0.1', port: 0 });
    expect(createClient).not.toHaveBeenCalled();
  });

  it('starts on listen and closes with the server', async () => {
    const destroy = vi.fn(() => Promise.resolve());
    const client = fakeClient({ destroy });
    const { app, createClient } = start(
      { DISCORD_ENABLED: 'true', DISCORD_GUILD_ID: GUILD },
      client,
    );
    expect(createClient).not.toHaveBeenCalled();
    await app.listen({ host: '127.0.0.1', port: 0 });
    expect(createClient).toHaveBeenCalledOnce();
    await app.close();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('keeps the server working while Discord is unreachable, and closes at once', async () => {
    const unreachable = Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' });
    const client = fakeClient({ fetchApplicationId: () => Promise.reject(unreachable) });
    const { app, logs } = start({ DISCORD_ENABLED: 'true', DISCORD_GUILD_ID: GUILD }, client);
    await app.listen({ host: '127.0.0.1', port: 0 });
    await vi.waitFor(() => {
      expect(logs()).toContain('Discord bot could not start, will try again');
    });

    const health = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(health.statusCode).toBe(200);

    const started = Date.now();
    await app.close();
    // Not held up by the 30 s wait before the next attempt.
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(logs()).not.toContain(TOKEN);
  });

  it('shows its state to the admin, and the roles once connected', async () => {
    const client = fakeClient({
      fetchServer: () =>
        Promise.resolve({
          name: 'Clan chat',
          roles: [
            { id: GUILD, name: '@everyone', position: 0, managed: false },
            { id: '10000000000000001', name: 'Members', position: 1, managed: false },
            { id: '10000000000000002', name: 'Officers', position: 5, managed: false },
            { id: '10000000000000003', name: 'Some bot', position: 9, managed: true },
          ],
        }),
    });
    const { app, captured } = start({ DISCORD_ENABLED: 'true', DISCORD_GUILD_ID: GUILD }, client);
    close = () => app.close();
    const get = (url: string) =>
      app.inject({ method: 'GET', url, headers: { host: 'localhost:3100' } });
    await app.listen({ host: '127.0.0.1', port: 0 });

    // Not connected yet: no roles.
    expect((await get('/api/v1/admin/discord/roles')).statusCode).toBe(409);
    captured.events?.ready([GUILD]);
    const state = adminDiscordResponseSchema.parse((await get('/api/v1/admin/discord')).json());
    expect(state).toMatchObject({ enabled: true, connection: 'connected', lastError: null });
    const roles = discordRolesResponseSchema.parse(
      (await get('/api/v1/admin/discord/roles')).json(),
    );
    expect(roles).toEqual({
      serverName: 'Clan chat',
      roles: [
        { id: '10000000000000002', name: 'Officers' },
        { id: '10000000000000001', name: 'Members' },
      ],
    });
  });

  it('lets the admin pick channels for routes, change them, test and delete them', async () => {
    const posted: { channelId: string; post: ChannelPost }[] = [];
    const refusal = Object.assign(new Error('Missing Permissions'), { status: 403, code: 50013 });
    let refuse = false;
    const client = fakeClient({
      fetchTextChannels: () =>
        Promise.resolve([
          { id: '10000000000000010', name: 'drops' },
          { id: '10000000000000011', name: 'general' },
        ]),
      postMessage: (channelId, post) => {
        if (refuse) return Promise.reject(refusal);
        posted.push({ channelId, post });
        return Promise.resolve();
      },
    });
    const { app, captured, logs } = start(
      { DISCORD_ENABLED: 'true', DISCORD_GUILD_ID: GUILD },
      client,
    );
    close = () => app.close();
    const send = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
      app.inject({
        method,
        url: `/api/v1/admin/discord${url}`,
        headers: {
          host: 'localhost:3100',
          ...(method === 'GET' ? {} : { origin: 'http://localhost:3100' }),
        },
        ...(payload === undefined ? {} : { payload }),
      });
    await app.listen({ host: '127.0.0.1', port: 0 });

    const route = { channelId: '10000000000000010', type: 'valuable_drop', minValue: 1_000_000 };
    // Not connected yet: no channels, so no routes either.
    expect((await send('GET', '/channels')).statusCode).toBe(409);
    expect((await send('POST', '/routes', route)).statusCode).toBe(409);
    captured.events?.ready([GUILD]);

    expect(discordChannelsResponseSchema.parse((await send('GET', '/channels')).json())).toEqual({
      channels: [
        { id: '10000000000000010', name: 'drops' },
        { id: '10000000000000011', name: 'general' },
      ],
    });
    const unknown = await send('POST', '/routes', { ...route, channelId: '10000000000000099' });
    expect(unknown.statusCode).toBe(400);
    expect(errorResponseSchema.parse(unknown.json()).error.details[0]?.path).toBe('channelId');

    const created = await send('POST', '/routes', route);
    expect(created.statusCode, created.body).toBe(200);
    const [made] = adminDiscordResponseSchema.parse(created.json()).routes;
    expect(made).toMatchObject({ ...route, channelName: 'drops', enabled: true });
    const id = String(made?.id);

    const changed = await send('PATCH', `/routes/${id}`, { minValue: 5_000_000, enabled: false });
    expect(adminDiscordResponseSchema.parse(changed.json()).routes[0]).toMatchObject({
      minValue: 5_000_000,
      enabled: false,
    });
    expect((await send('PATCH', `/routes/${id}`, {})).statusCode).toBe(400);
    expect((await send('PATCH', '/routes/999', { enabled: true })).statusCode).toBe(404);

    // Other types have no minimum value.
    const pets = { channelId: '10000000000000011', type: 'pet' };
    expect((await send('POST', '/routes', { ...pets, minValue: 1 })).statusCode).toBe(400);
    const petRoute = await send('POST', '/routes', pets);
    expect(petRoute.statusCode, petRoute.body).toBe(200);
    const madePets = adminDiscordResponseSchema.parse(petRoute.json()).routes[1];
    expect(madePets).toMatchObject({ type: 'pet', minValue: null, channelName: 'general' });
    const petMinimum = await send('PATCH', `/routes/${String(madePets?.id)}`, { minValue: 1 });
    expect(petMinimum.statusCode).toBe(400);
    expect(errorResponseSchema.parse(petMinimum.json()).error.details[0]?.path).toBe('minValue');
    expect((await send('DELETE', `/routes/${String(madePets?.id)}`)).statusCode).toBe(204);

    expect((await send('POST', `/routes/${id}/test`)).statusCode).toBe(204);
    expect(posted.map(({ channelId, post }) => [channelId, post.embed.title])).toEqual([
      ['10000000000000010', 'Test message'],
    ]);
    refuse = true;
    const refused = await send('POST', `/routes/${id}/test`);
    expect(refused.statusCode).toBe(409);
    expect(errorResponseSchema.parse(refused.json()).error.message).toMatch(
      /^The bot may not post in #drops: give it View Channel, Send Messages/,
    );

    expect((await send('DELETE', `/routes/${id}`)).statusCode).toBe(204);
    expect((await send('DELETE', `/routes/${id}`)).statusCode).toBe(404);
    expect(adminDiscordResponseSchema.parse((await send('GET', '')).json()).routes).toEqual([]);
    expect(logs()).not.toContain('10000000000000010');
  });
});
