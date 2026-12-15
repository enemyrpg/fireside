import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { testConfig, testDatabase } from '../test-utils.js';
import type { DiscordClient } from './client.js';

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
    leaveGuild: () => Promise.resolve(),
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
  const createClient = vi.fn(() => client);
  const app = buildApp({
    config: testConfig({ LOG_LEVEL: 'info', BACKUP_ENABLED: 'false', ...env }),
    db: testDatabase(),
    jobs: true,
    logStream,
    discord: { createClient, readToken: () => ({ ok: true, token: TOKEN }) },
  });
  return { app, createClient, logs: () => logs };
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
});
