import { describe, expect, it, vi } from 'vitest';
import type { DiscordConfig } from '../config.js';
import { NOT_HERE_ANSWER, START_RETRY_MS, startDiscordBot, UNKNOWN_COMMAND_ANSWER } from './bot.js';
import { HIDE_BUTTON_ID } from './client.js';
import { POSTS_ID_PREFIX } from './posts-command.js';
import { testDatabase } from '../test-utils.js';
import { FIRST_USER_ID } from '../users/users.js';
import type {
  AutocompleteRequest,
  ButtonPress,
  ChannelPost,
  DiscordChannel,
  CommandInteraction,
  DiscordClient,
  DiscordClientEvents,
  Interaction,
  MessageComponents,
  ModalDefinition,
  OptionChoice,
} from './client.js';
import {
  COMMAND_DEFINITIONS,
  COMMAND_NAME,
  SECRET_ANSWER_MINUTES,
  KEY_FORM_FIELD,
  KEY_FORM_ID,
  LINK_FORM_FIELD,
  LINK_FORM_ID,
} from './commands.js';
import { createLinkCode } from './links.js';
import { updateDiscordSettings } from './settings.js';

const GUILD = '123456789012345678';
const OTHER_GUILD = '876543210987654321';
const APP = '111111111111111111';
const DISCORD_USER = '333333333333333333';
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
  replies: {
    interaction: Interaction;
    content: string;
    hideButton: boolean;
    components?: MessageComponents;
  }[] = [];
  updates: { press: ButtonPress; content: string; components: MessageComponents }[] = [];
  suggestions: { request: AutocompleteRequest; choices: OptionChoice[] }[] = [];
  deleted: string[] = [];
  deleteFailures: Error[] = [];
  pressed: ButtonPress[] = [];
  forms: ModalDefinition[] = [];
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
  showForm(_interaction: Interaction, form: ModalDefinition) {
    this.forms.push(form);
    return Promise.resolve();
  }
  replyPrivately(
    interaction: Interaction,
    content: string,
    options?: { hideButton?: boolean; components?: MessageComponents },
  ) {
    this.replies.push({
      interaction,
      content,
      hideButton: options?.hideButton ?? false,
      ...(options?.components ? { components: options.components } : {}),
    });
    return Promise.resolve();
  }
  updatePressedMessage(press: ButtonPress, content: string, components: MessageComponents) {
    this.updates.push({ press, content, components });
    return Promise.resolve();
  }
  suggest(request: AutocompleteRequest, choices: OptionChoice[]) {
    this.suggestions.push({ request, choices });
    return Promise.resolve();
  }
  deleteAnswer(applicationId: string, interactionToken: string) {
    const failure = this.deleteFailures.shift();
    if (failure !== undefined) return Promise.reject(failure);
    this.deleted.push(`${applicationId} ${interactionToken}`);
    return Promise.resolve();
  }
  posts: { channelId: string; post: ChannelPost }[] = [];
  postFailures: Error[] = [];
  channels: DiscordChannel[] = [{ id: '10000000000000010', name: 'drops' }];
  fetchTextChannels(guildId: string) {
    this.calls.push(`fetchTextChannels ${guildId}`);
    return Promise.resolve(this.channels);
  }
  postMessage(channelId: string, post: ChannelPost) {
    const failure = this.postFailures.shift();
    if (failure !== undefined) return Promise.reject(failure);
    this.posts.push({ channelId, post });
    return Promise.resolve();
  }
  emojis: { name: string; png: Buffer }[] = [];
  deletedEmojis: string[] = [];
  createEmoji(_applicationId: string, name: string, png: Buffer) {
    this.emojis.push({ name, png });
    return Promise.resolve(`30000000000000000${String(this.emojis.length)}`);
  }
  deleteEmoji(_applicationId: string, emojiId: string) {
    this.deletedEmojis.push(emojiId);
    return Promise.resolve();
  }
  deletePressedMessage(_applicationId: string, press: ButtonPress) {
    this.pressed.push(press);
    return Promise.resolve();
  }
  leaveGuild(guildId: string) {
    this.left.push(guildId);
    return Promise.resolve();
  }
  fetchServer(guildId: string) {
    this.calls.push(`fetchServer ${guildId}`);
    return Promise.resolve({
      name: 'Clan chat',
      roles: [{ id: '10000000000000001', name: 'Members', position: 1, managed: false }],
    });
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
  const database = testDatabase();
  const bot = startDiscordBot({
    config: { ...CONFIG, ...options.config },
    db: database.db,
    publicUrl: null,
    maxUsers: null,
    timeZone: 'UTC',
    log,
    createClient: (token, events) => {
      client.token = token;
      client.events = events;
      return client;
    },
    readToken: () => ({ ok: true, token: TOKEN }),
    sleep,
  });
  return { bot, client, lines, sleep, db: database.db };
}

const interaction = (overrides: Partial<CommandInteraction> = {}): CommandInteraction => ({
  id: '222222222222222222',
  token: 'interaction-token',
  guildId: GUILD,
  userId: DISCORD_USER,
  memberRoleIds: [],
  names: null,
  command: COMMAND_NAME,
  subcommand: 'status',
  options: {},
  ...overrides,
});

describe('startDiscordBot', () => {
  it('does nothing when the bot is off', () => {
    const createClient = vi.fn();
    const readToken = vi.fn();
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    startDiscordBot({
      config: { ...CONFIG, enabled: false },
      db: testDatabase().db,
      publicUrl: null,
      maxUsers: null,
      timeZone: 'UTC',
      log,
      createClient,
      readToken,
    });
    expect(readToken).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('logs why and creates no client when the token file is unusable', () => {
    const createClient = vi.fn();
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    startDiscordBot({
      config: CONFIG,
      db: testDatabase().db,
      publicUrl: null,
      maxUsers: null,
      timeZone: 'UTC',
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
    expect(client.replies[0]?.content).toMatch(
      / is up and connected to Discord\.\nYou're not linked/,
    );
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

  it('opens the link form when no code is given, and links with the code sent in it', async () => {
    const { bot, client, db } = setup();
    await bot.started;
    client.events.command(interaction({ subcommand: 'link' }));
    expect(client.forms).toHaveLength(1);
    expect(client.forms[0]?.custom_id).toBe(LINK_FORM_ID);

    const { code } = createLinkCode(db, FIRST_USER_ID);
    client.events.modalSubmit({
      id: '1',
      token: 'interaction-token',
      guildId: GUILD,
      userId: DISCORD_USER,
      memberRoleIds: [],
      names: null,
      formId: LINK_FORM_ID,
      fields: { [LINK_FORM_FIELD]: code },
    });
    expect(client.replies.at(-1)?.content).toMatch(/^Linked to the user `admin`/);
    client.events.command(interaction());
    expect(client.replies.at(-1)?.content).toMatch(/You're linked to the user `admin`\.$/);
  });

  it('shows a new API key only in the answer, never in the log', async () => {
    const { bot, client, db, lines } = setup();
    await bot.started;
    updateDiscordSettings(
      db,
      { apiKeyCommand: true },
      { actorUserId: FIRST_USER_ID, now: new Date() },
    );
    const { code } = createLinkCode(db, FIRST_USER_ID);
    client.events.command(interaction({ subcommand: 'link', options: { code } }));
    client.events.command(interaction({ subcommand: 'api-key' }));
    expect(client.forms.at(-1)?.custom_id).toBe(KEY_FORM_ID);
    client.events.modalSubmit({
      ...interaction(),
      formId: KEY_FORM_ID,
      fields: { [KEY_FORM_FIELD]: 'Secret laptop' },
    });
    const key = /\n```\n(\S+)\n```\n/.exec(client.replies.at(-1)?.content ?? '')?.[1];
    expect(key).toBeDefined();
    const logged = JSON.stringify(lines);
    expect(logged).not.toContain(key);
    expect(logged).not.toContain('Secret laptop');
    expect(logged).not.toContain(code);
  });

  it('refuses forms from other servers', async () => {
    const { bot, client } = setup();
    await bot.started;
    client.events.modalSubmit({
      id: '1',
      token: 't',
      guildId: OTHER_GUILD,
      userId: DISCORD_USER,
      memberRoleIds: [],
      names: null,
      formId: LINK_FORM_ID,
      fields: { [LINK_FORM_FIELD]: 'ABCD-EFGH' },
    });
    expect(client.replies.map(({ content }) => content)).toEqual([NOT_HERE_ANSWER]);
  });

  it('never logs a link code or a Discord user ID', async () => {
    const { bot, client, lines, db } = setup();
    await bot.started;
    const { code } = createLinkCode(db, FIRST_USER_ID);
    client.events.command(interaction({ subcommand: 'link', options: { code } }));
    client.events.command(interaction({ subcommand: 'link', options: { code: 'ABCD-EFGH' } }));
    const logged = JSON.stringify(lines);
    expect(logged).not.toContain(code);
    expect(logged).not.toContain(DISCORD_USER);
  });
  describe('answers with a secret', () => {
    const SECRET_MS = SECRET_ANSWER_MINUTES * 60 * 1000;

    async function keyAnswer() {
      const started = setup();
      await started.bot.started;
      updateDiscordSettings(
        started.db,
        { apiKeyCommand: true },
        { actorUserId: FIRST_USER_ID, now: new Date() },
      );
      const { code } = createLinkCode(started.db, FIRST_USER_ID);
      started.client.events.command(interaction({ subcommand: 'link', options: { code } }));
      started.client.events.modalSubmit({
        ...interaction({ token: 'key-form-token' }),
        formId: KEY_FORM_ID,
        fields: { [KEY_FORM_FIELD]: 'Laptop' },
      });
      // Let the reply's promise settle so the removal is scheduled.
      await vi.advanceTimersByTimeAsync(0);
      return started;
    }

    const press = (overrides: Partial<ButtonPress> = {}): ButtonPress => ({
      id: '444444444444444444',
      token: 'button-token',
      guildId: GUILD,
      userId: DISCORD_USER,
      memberRoleIds: [],
      names: null,
      buttonId: HIDE_BUTTON_ID,
      values: [],
      ...overrides,
    });

    it('gives only secret answers the button, and removes them after a while', async () => {
      vi.useFakeTimers();
      try {
        const { client } = await keyAnswer();
        expect(client.replies.map(({ hideButton }) => hideButton)).toEqual([false, true]);
        await vi.advanceTimersByTimeAsync(SECRET_MS - 1);
        expect(client.deleted).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(client.deleted).toEqual([`${APP} key-form-token`]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('ignores an answer that is already gone, and logs other failures without content', async () => {
      vi.useFakeTimers();
      try {
        const gone = await keyAnswer();
        gone.client.deleteFailures = [Object.assign(new Error('Unknown Message'), { status: 404 })];
        await vi.advanceTimersByTimeAsync(SECRET_MS);
        expect(gone.lines.filter(({ level }) => level === 'warn')).toEqual([]);

        const failing = await keyAnswer();
        failing.client.deleteFailures = [
          Object.assign(new Error('Internal Server Error'), { status: 500 }),
        ];
        await vi.advanceTimersByTimeAsync(SECRET_MS);
        const warnings = failing.lines.filter(({ level }) => level === 'warn');
        expect(warnings.map(({ msg }) => msg)).toEqual(['Discord bot could not remove an answer']);
        expect(JSON.stringify(warnings)).not.toContain('key-form-token');
      } finally {
        vi.useRealTimers();
      }
    });

    it('removes nothing after it has stopped', async () => {
      vi.useFakeTimers();
      try {
        const { bot, client } = await keyAnswer();
        await bot.stop();
        await vi.advanceTimersByTimeAsync(SECRET_MS);
        expect(client.deleted).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('removes the message when its button is pressed', async () => {
      const { bot, client } = setup();
      await bot.started;
      client.events.buttonPress(press());
      expect(client.pressed.map(({ token }) => token)).toEqual(['button-token']);
      expect(client.replies).toEqual([]);
    });

    it('refuses unknown buttons and buttons from other servers', async () => {
      const { bot, client } = setup();
      await bot.started;
      client.events.buttonPress(press({ buttonId: 'something-else' }));
      client.events.buttonPress(press({ guildId: OTHER_GUILD }));
      expect(client.pressed).toEqual([]);
      expect(client.replies.map(({ content }) => content)).toEqual([
        UNKNOWN_COMMAND_ANSWER,
        NOT_HERE_ANSWER,
      ]);
    });

    it('answers the posts command with a menu, changes it when used, and suggests accounts', async () => {
      const { bot, client } = setup();
      await bot.started;
      client.events.command(interaction({ subcommand: 'posts' }));
      // Not linked: a plain answer, no menu.
      expect(client.replies[0]?.content).toMatch(/^You're not linked\./);
      expect(client.replies[0]?.components).toBeUndefined();
      client.events.buttonPress(press({ buttonId: `${POSTS_ID_PREFIX}pick:0`, values: ['1'] }));
      await vi.waitFor(() => {
        expect(client.updates.map(({ content }) => content)).toEqual([
          `This menu has expired. Use \`/${COMMAND_NAME} posts\` again.`,
        ]);
      });
      const request = { ...interaction({ subcommand: 'posts' }), focused: 'account' };
      client.events.autocomplete(request);
      client.events.autocomplete({ ...request, guildId: OTHER_GUILD });
      await vi.waitFor(() => {
        expect(client.suggestions.map(({ choices }) => choices)).toEqual([[], []]);
      });
    });
  });
});
