import { describe, expect, it, vi } from 'vitest';
import type { DiscordConfig } from '../config.js';
import { NOT_HERE_ANSWER, START_RETRY_MS, startDiscordBot, UNKNOWN_COMMAND_ANSWER } from './bot.js';
import type { CommandInteraction, DiscordClient, DiscordClientEvents } from './client.js';
import { COMMAND_DEFINITIONS, COMMAND_NAME } from './commands.js';

const GUILD = '123456789012345678';
const OTHER_GUILD = '876543210987654321';
const APP = '111111111111111111';
// Not a real token: only something to look for in the logs.
const TOKEN = 'test-token-that-must-never-be-logged';

const CONFIG: DiscordConfig = {
  enabled: true,
  tokenFile: '/secrets/discord-token',
  guildId: GUILD,
  applicationId: null,
};

class FakeClient implements DiscordClient {
  events!: DiscordClientEvents;
  token = '';
  failures: Error[] = [];
  calls: string[] = [];
  replies: { interaction: CommandInteraction; content: string }[] = [];
  left: string[] = [];
  commands: unknown;

  private next(name: string) {
    this.calls.push(name);
    const failure = this.failures.shift();
    if (failure !== undefined) throw failure;
  }
  fetchApplicationId() {
    this.next('fetchApplicationId');
    return Promise.resolve(APP);
  }
  setGuildCommands(applicationId: string, guildId: string, commands: unknown) {
    this.next(`setGuildCommands ${applicationId} ${guildId}`);
    this.commands = commands;
    return Promise.resolve();
  }
  connect() {
    this.next('connect');
    return Promise.resolve();
  }
  replyPrivately(interaction: CommandInteraction, content: string) {
    this.replies.push({ interaction, content });
    return Promise.resolve();
  }
  leaveGuild(guildId: string) {
    this.left.push(guildId);
    return Promise.resolve();
  }
  destroy() {
    this.calls.push('destroy');
    return Promise.resolve();
  }
}

function setup(options: { config?: Partial<DiscordConfig>; failures?: Error[] } = {}) {
  const client = new FakeClient();
  client.failures = options.failures ?? [];
  const lines: { level: string; obj: object; msg: string }[] = [];
  const log = {
    info: (obj: object, msg: string) => lines.push({ level: 'info', obj, msg }),
    warn: (obj: object, msg: string) => lines.push({ level: 'warn', obj, msg }),
    error: (obj: object, msg: string) => lines.push({ level: 'error', obj, msg }),
  };
  const sleep = vi.fn(() => Promise.resolve());
  const bot = startDiscordBot({
    config: { ...CONFIG, ...options.config },
    log,
    createClient: (token, events) => {
      client.token = token;
      client.events = events;
      return client;
    },
    readToken: () => ({ ok: true, token: TOKEN }),
    sleep,
  });
  return { bot, client, lines, sleep };
}

const interaction = (overrides: Partial<CommandInteraction> = {}): CommandInteraction => ({
  id: '222222222222222222',
  token: 'interaction-token',
  guildId: GUILD,
  command: COMMAND_NAME,
  subcommand: 'status',
  ...overrides,
});

describe('startDiscordBot', () => {
  it('does nothing when the bot is off', () => {
    const createClient = vi.fn();
    const readToken = vi.fn();
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    startDiscordBot({ config: { ...CONFIG, enabled: false }, log, createClient, readToken });
    expect(readToken).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('logs why and creates no client when the token file is unusable', () => {
    const createClient = vi.fn();
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    startDiscordBot({
      config: CONFIG,
      log,
      createClient,
      readToken: () => ({ ok: false, problem: '/secrets/discord-token does not exist' }),
    });
    expect(createClient).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith(
      {},
      'Discord bot not started: /secrets/discord-token does not exist. See docs/discord.md',
    );
  });

  it('reads the application ID, registers the commands in its server, then connects', async () => {
    const { bot, client } = setup();
    await bot.started;
    expect(client.token).toBe(TOKEN);
    expect(client.calls).toEqual([
      'fetchApplicationId',
      `setGuildCommands ${APP} ${GUILD}`,
      'connect',
    ]);
    expect(client.commands).toBe(COMMAND_DEFINITIONS);
  });

  it('uses DISCORD_APPLICATION_ID when it is set', async () => {
    const { bot, client } = setup({ config: { applicationId: '999999999999999999' } });
    await bot.started;
    expect(client.calls).toEqual([`setGuildCommands 999999999999999999 ${GUILD}`, 'connect']);
  });

  it('retries a failed start with growing waits', async () => {
    const networkError = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const { bot, client, lines, sleep } = setup({ failures: [networkError, networkError] });
    await bot.started;
    expect(sleep.mock.calls).toEqual([[START_RETRY_MS[0]], [START_RETRY_MS[1]]]);
    expect(client.calls.at(-1)).toBe('connect');
    expect(lines.filter(({ level }) => level === 'warn')).toMatchObject([
      {
        obj: { message: 'Network error ECONNREFUSED', retryInSeconds: 30 },
        msg: 'Discord bot could not start, will try again',
      },
      { obj: { retryInSeconds: 60 } },
    ]);
  });

  it('gives up at once when Discord refuses the token', async () => {
    const refused = Object.assign(new Error('401: Unauthorized'), { status: 401, code: 0 });
    const { bot, client, lines, sleep } = setup({ failures: [refused] });
    await bot.started;
    expect(sleep).not.toHaveBeenCalled();
    expect(client.calls).toEqual(['fetchApplicationId', 'destroy']);
    expect(lines).toEqual([
      {
        level: 'error',
        obj: {
          message: 'Discord answered 401 (code 0)',
          status: 401,
          unauthorized: true,
          fatal: true,
        },
        msg: 'Discord refused the bot token: check DISCORD_TOKEN_FILE, then restart',
      },
    ]);
  });

  it('stops without connecting when stopped during the start', async () => {
    const { bot, client } = setup();
    await bot.stop();
    await bot.started;
    expect(client.calls).not.toContain('connect');
    expect(client.calls).toContain('destroy');
  });

  it('answers the status command privately in its own server', async () => {
    const { bot, client } = setup();
    await bot.started;
    client.events.command(interaction());
    expect(client.replies).toHaveLength(1);
    expect(client.replies[0]?.content).toMatch(/ is up and connected to Discord\.$/);
  });

  it('refuses commands from other servers and DMs', async () => {
    const { bot, client } = setup();
    await bot.started;
    client.events.command(interaction({ guildId: OTHER_GUILD }));
    client.events.command(interaction({ guildId: null }));
    expect(client.replies.map(({ content }) => content)).toEqual([
      NOT_HERE_ANSWER,
      NOT_HERE_ANSWER,
    ]);
  });

  it('answers an unknown subcommand without failing', async () => {
    const { bot, client } = setup();
    await bot.started;
    client.events.command(interaction({ subcommand: 'gone' }));
    client.events.command(interaction({ command: 'other' }));
    expect(client.replies.map(({ content }) => content)).toEqual([
      UNKNOWN_COMMAND_ANSWER,
      UNKNOWN_COMMAND_ANSWER,
    ]);
  });

  it('leaves every other server, once', async () => {
    const { bot, client, lines } = setup();
    await bot.started;
    client.events.ready([GUILD, OTHER_GUILD]);
    client.events.guildAvailable(OTHER_GUILD);
    client.events.guildAvailable(GUILD);
    expect(client.left).toEqual([OTHER_GUILD]);
    expect(lines).toContainEqual(
      expect.objectContaining({ level: 'info', obj: { servers: 2 }, msg: 'Discord bot connected' }),
    );
  });

  it('warns when the bot is not in its own server', async () => {
    const { bot, client, lines } = setup();
    await bot.started;
    client.events.ready([]);
    expect(
      lines.some(
        ({ level, msg }) => level === 'warn' && msg.includes('not in the server DISCORD_GUILD_ID'),
      ),
    ).toBe(true);
  });

  it('logs a refused token on the connection as an error', async () => {
    const { bot, client, lines } = setup();
    await bot.started;
    client.events.connectionError({
      message: 'Gateway: Authentication failed',
      status: null,
      unauthorized: true,
      fatal: true,
    });
    expect(lines.at(-1)).toMatchObject({
      level: 'error',
      msg: 'Discord refused the bot token: check DISCORD_TOKEN_FILE, then restart',
    });
  });

  it('never logs the token or an interaction token', async () => {
    const networkError = Object.assign(new Error(`failed with ${TOKEN}`), { code: 'ETIMEDOUT' });
    const { bot, client, lines } = setup({ failures: [networkError] });
    await bot.started;
    client.events.ready([GUILD, OTHER_GUILD]);
    client.events.command(interaction({ guildId: OTHER_GUILD }));
    const logged = JSON.stringify(lines);
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain('interaction-token');
  });

  it('closes the connection when stopped, once', async () => {
    const { bot, client } = setup();
    await bot.started;
    await bot.stop();
    await bot.stop();
    expect(client.calls.filter((call) => call === 'destroy')).toHaveLength(1);
  });
});
