import { systemClock, type Clock } from '../auth/api-keys.js';
import { HardLimiter, type LimitRule } from '../auth/login-limiter.js';
import type { DiscordConfig } from '../config.js';
import type { Db } from '../db/index.js';
import type { JobLogger } from '../jobs/session-timeout.js';
import {
  createDiscordClient,
  describeFailure,
  HIDE_BUTTON_ID,
  type DiscordChannel,
  type DiscordClient,
  type DiscordServer,
  type Interaction,
  type DiscordClientEvents,
  type MessageComponents,
} from './client.js';
import {
  answerAutocomplete,
  answerCommand,
  answerForm,
  answerPress,
  COMMAND_DEFINITIONS,
  SECRET_ANSWER_MINUTES,
  type Answer,
  type CommandContext,
} from './commands.js';
import { createEmojiMaker } from './posts/emojis.js';
import { createPostSender } from './posts/sender.js';
import { queueWeeklySummaries } from './posts/weekly.js';
import { testPost } from './posts/message.js';
import { readTokenFile, type TokenResult } from './token.js';
import { WindowLimiter } from './window-limiter.js';

// The Discord bot (docs/discord.md). Started once the server listens, and only
// when DISCORD_ENABLED is on. It never stops the server: a missing token file,
// a refused token or Discord being down is logged, and the rest of the server
// works as before.
//
// - Startup: read the token, register the commands in DISCORD_GUILD_ID (which
//   replaces any old ones), then connect. Network failures are retried with
//   growing waits; a refused token is not.
// - Guild lock: commands from anywhere but DISCORD_GUILD_ID are refused, and
//   the bot leaves every other server it is in or is added to.
// - Logs start with "Discord", hold no token, interaction token, command
//   options or Discord user IDs, and only the failure's status or code.

/** Waits between start attempts. The last one repeats. */
export const START_RETRY_MS = [30_000, 60_000, 120_000, 300_000, 600_000] as const;

export const NOT_HERE_ANSWER = 'This bot only answers in its own Discord server.';
export const UNKNOWN_COMMAND_ANSWER = "This command isn't available on this server yet.";
export const FAILED_ANSWER = 'Something went wrong on the server. Try again later.';

/** Wrong link codes per Discord user: 5 free, then waits that double up to 15 minutes. */
export const LINK_RULE: LimitRule = { free: 5, maxDelayMs: 15 * 60 * 1000 };
/** Join links per Discord user and hour. */
export const JOIN_LINKS_PER_HOUR = 3;
/** Password reset links one Discord user may get in an hour. */
export const RESET_LINKS_PER_HOUR = 3;
/** API keys one Discord user may create in an hour. */
export const API_KEYS_PER_HOUR = 3;
/** When an answer with a secret is deleted. Discord allows it for 15 minutes. */
export const SECRET_ANSWER_MS = SECRET_ANSWER_MINUTES * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** How often the outbox is checked for posts to send. */
export const POST_INTERVAL_MS = 5_000;
/** How often the bot checks whether a weekly summary is due. */
export const WEEKLY_CHECK_MS = 60_000;

export interface DiscordBotOptions {
  config: DiscordConfig;
  db: Db;
  /** `PUBLIC_URL`, for links to the dashboard in answers. */
  publicUrl: string | null;
  /** `MAX_USERS`, or `null`. */
  maxUsers: number | null;
  /** `TZ`: weekly summaries are for the local week. */
  timeZone: string;
  log: JobLogger;
  now?: Clock;
  /** Tests pass a fake. Nothing else may. */
  createClient?: (token: string, events: DiscordClientEvents) => DiscordClient;
  readToken?: (path: string) => TokenResult;
  sleep?: (ms: number) => Promise<void>;
}

/** The connection as the bot last saw it, for Settings → Discord. Never holds a secret. */
export interface DiscordBotStatus {
  connection: 'off' | 'starting' | 'connected' | 'failed';
  /** The last problem: a status or error code, as logged. */
  lastError: string | null;
  lastErrorAt: string | null;
}

export interface DiscordBot {
  /** Resolves once the first start attempt is over (tests). */
  readonly started: Promise<void>;
  status(): DiscordBotStatus;
  /** The server's name and roles, or `null` when the bot isn't connected. */
  fetchServer(): Promise<DiscordServer | null>;
  /** The server's text channels, or `null` when the bot isn't connected. */
  fetchTextChannels(): Promise<DiscordChannel[] | null>;
  /**
   * Posts a test message in a channel. `false` when the bot isn't
   * connected; Discord's refusal is thrown.
   */
  postTest(channelId: string, channelName: string): Promise<boolean>;
  /** Sends the posts that are due now (tests; the bot does it by itself). */
  sendPosts(): Promise<void>;
  /** Closes the connection. Safe to call more than once. */
  stop(): Promise<void>;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    // Never keeps the process alive on its own.
    setTimeout(resolve, ms).unref();
  });

/** A bot that never started: off, or failed before connecting. */
function notStarted(status: DiscordBotStatus): DiscordBot {
  return {
    started: Promise.resolve(),
    status: () => status,
    fetchServer: () => Promise.resolve(null),
    fetchTextChannels: () => Promise.resolve(null),
    postTest: () => Promise.resolve(false),
    sendPosts: () => Promise.resolve(),
    stop: () => Promise.resolve(),
  };
}

const OFF: DiscordBotStatus = { connection: 'off', lastError: null, lastErrorAt: null };

export function startDiscordBot({
  config,
  db,
  publicUrl,
  maxUsers,
  timeZone,
  log,
  now,
  createClient = createDiscordClient,
  readToken = readTokenFile,
  sleep = defaultSleep,
}: DiscordBotOptions): DiscordBot {
  const guildId = config.guildId;
  if (!config.enabled || guildId === null) return notStarted(OFF);
  const clock = now ?? systemClock;

  const token = readToken(config.tokenFile);
  if (!token.ok) {
    log.warn({}, `Discord bot not started: ${token.problem}. See docs/discord.md`);
    return notStarted({
      connection: 'failed',
      lastError: `Token file: ${token.problem}`,
      lastErrorAt: clock().toISOString(),
    });
  }

  let state: DiscordBotStatus = { connection: 'starting', lastError: null, lastErrorAt: null };
  const failed = (message: string, connection: DiscordBotStatus['connection']) => {
    state = { connection, lastError: message, lastErrorAt: clock().toISOString() };
  };

  let stopped = false;
  // A function, so TypeScript doesn't assume it is still false after an `await`.
  const isStopped = () => stopped;
  const left = new Set<string>();

  const leave = (otherGuildId: string) => {
    if (otherGuildId === guildId || left.has(otherGuildId)) return;
    left.add(otherGuildId);
    log.warn({}, 'Discord bot is leaving a server other than DISCORD_GUILD_ID');
    client.leaveGuild(otherGuildId).catch((error: unknown) => {
      left.delete(otherGuildId);
      log.warn({ ...describeFailure(error) }, 'Discord bot could not leave the other server');
    });
  };

  const context: CommandContext = {
    db,
    publicUrl,
    maxUsers,
    linkLimiter: new HardLimiter(LINK_RULE, now ? { now } : {}),
    joinLimiter: new WindowLimiter(JOIN_LINKS_PER_HOUR, HOUR_MS, now),
    resetLimiter: new WindowLimiter(RESET_LINKS_PER_HOUR, HOUR_MS, now),
    keyLimiter: new WindowLimiter(API_KEYS_PER_HOUR, HOUR_MS, now),
    ...(now ? { now } : {}),
  };

  // Set once the bot has started: needed to delete its own answers.
  let applicationId: string | null = null;
  const removals = new Set<ReturnType<typeof setTimeout>>();

  /** Deletes an answer with a secret after a while (docs/discord.md). */
  const removeLater = (interactionToken: string) => {
    const timer = setTimeout(() => {
      removals.delete(timer);
      if (applicationId === null || isStopped()) return;
      client.deleteAnswer(applicationId, interactionToken).catch((error: unknown) => {
        const failure = describeFailure(error);
        // Already gone: the button was pressed.
        if (failure.status === 404) return;
        log.warn({ ...failure }, 'Discord bot could not remove an answer');
      });
    }, SECRET_ANSWER_MS);
    // Never keeps the process alive.
    timer.unref();
    removals.add(timer);
  };

  const reply = (
    interaction: Interaction,
    content: string,
    secret = false,
    components?: MessageComponents,
  ) => {
    client
      .replyPrivately(interaction, content, {
        hideButton: secret,
        ...(components ? { components } : {}),
      })
      .then(() => {
        if (secret) removeLater(interaction.token);
      })
      .catch((error: unknown) => {
        log.warn({ ...describeFailure(error) }, 'Discord bot could not answer a command');
      });
  };

  const send = (interaction: Parameters<DiscordClient['showForm']>[0], answer: Answer) => {
    if (answer.kind === 'message') {
      reply(interaction, answer.content, answer.secret, answer.components);
      return;
    }
    // Only a menu or button can change the message it is on.
    if (answer.kind === 'update') {
      reply(interaction, UNKNOWN_COMMAND_ANSWER);
      return;
    }
    client.showForm(interaction, answer.form).catch((error: unknown) => {
      log.warn({ ...describeFailure(error) }, 'Discord bot could not open a form');
    });
  };

  /** Runs a handler; a failure is logged (without details) and answered. */
  const answerSafely = (work: () => Answer | null): Answer => {
    try {
      return work() ?? { kind: 'message', content: UNKNOWN_COMMAND_ANSWER };
    } catch (error) {
      log.error(
        { err: { name: error instanceof Error ? error.name : 'unknown' } },
        'Discord command failed',
      );
      return { kind: 'message', content: FAILED_ANSWER };
    }
  };

  const events: DiscordClientEvents = {
    ready(guildIds) {
      state = { ...state, connection: 'connected' };
      log.info({ servers: guildIds.length }, 'Discord bot connected');
      if (!guildIds.includes(guildId)) {
        log.warn(
          {},
          'Discord bot is not in the server DISCORD_GUILD_ID: add it with the invite link (docs/discord.md)',
        );
      }
      for (const id of guildIds) leave(id);
    },
    guildAvailable(id) {
      leave(id);
    },
    command(interaction) {
      if (interaction.guildId !== guildId) {
        reply(interaction, NOT_HERE_ANSWER);
        return;
      }
      send(
        interaction,
        answerSafely(() => answerCommand(interaction, context)),
      );
    },
    modalSubmit(submission) {
      if (submission.guildId !== guildId) {
        reply(submission, NOT_HERE_ANSWER);
        return;
      }
      const answer = answerSafely(() => answerForm(submission, context));
      // A form is never answered with another form.
      if (answer.kind === 'message') reply(submission, answer.content, answer.secret);
      else reply(submission, UNKNOWN_COMMAND_ANSWER);
    },
    buttonPress(press) {
      if (press.guildId !== guildId) {
        reply(press, NOT_HERE_ANSWER);
        return;
      }
      if (press.buttonId === HIDE_BUTTON_ID) {
        if (applicationId === null) {
          reply(press, UNKNOWN_COMMAND_ANSWER);
          return;
        }
        client.deletePressedMessage(applicationId, press).catch((error: unknown) => {
          log.warn({ ...describeFailure(error) }, 'Discord bot could not remove an answer');
        });
        return;
      }
      const answer = answerSafely(() => answerPress(press, context));
      if (answer.kind === 'update') {
        client
          .updatePressedMessage(press, answer.content, answer.components)
          .catch((error: unknown) => {
            log.warn({ ...describeFailure(error) }, 'Discord bot could not update a menu');
          });
      } else if (answer.kind === 'message') {
        reply(press, answer.content, answer.secret, answer.components);
      } else {
        reply(press, UNKNOWN_COMMAND_ANSWER);
      }
    },
    autocomplete(request) {
      let choices: ReturnType<typeof answerAutocomplete> = [];
      // Never suggests anything outside the bot's own server.
      if (request.guildId === guildId) {
        try {
          choices = answerAutocomplete(request, context);
        } catch (error) {
          log.error(
            { err: { name: error instanceof Error ? error.name : 'unknown' } },
            'Discord command failed',
          );
        }
      }
      client.suggest(request, choices).catch((error: unknown) => {
        log.warn({ ...describeFailure(error) }, 'Discord bot could not suggest options');
      });
    },
    connectionError(failure) {
      failed(failure.message, failure.fatal ? 'failed' : state.connection);
      if (failure.unauthorized) {
        log.error(
          { ...failure },
          'Discord refused the bot token: check DISCORD_TOKEN_FILE, then restart',
        );
      } else {
        log.warn({ ...failure }, 'Discord connection problem');
      }
    },
  };

  const client = createClient(token.token, events);

  // Posts from the outbox, only while connected (docs/discord.md).
  const emojis = createEmojiMaker({
    db,
    client,
    log,
    now: clock,
    applicationId: () => applicationId,
  });
  const sender = createPostSender({ db, client, log, now: clock, timeZone, emojis });
  let lastWeeklyCheck = 0;
  const postTimer = setInterval(() => {
    if (state.connection !== 'connected' || isStopped()) return;
    const at = clock();
    // The shared weekly summary, once a minute: a week is only due from Monday noon.
    if (at.getTime() - lastWeeklyCheck >= WEEKLY_CHECK_MS) {
      lastWeeklyCheck = at.getTime();
      try {
        queueWeeklySummaries(db, { now: at, timeZone });
      } catch (error) {
        log.error(
          { err: { name: error instanceof Error ? error.name : 'unknown' } },
          'Discord weekly summary failed',
        );
      }
      // Emojis of icons that changed, or all of them when turned off.
      void emojis.cleanUp();
    }
    void sender.run();
  }, POST_INTERVAL_MS);
  // Never keeps the process alive.
  postTimer.unref();

  const start = async () => {
    for (let attempt = 0; !isStopped(); attempt += 1) {
      try {
        const appId = config.applicationId ?? (await client.fetchApplicationId());
        applicationId = appId;
        if (isStopped()) return;
        await client.setGuildCommands(appId, guildId, COMMAND_DEFINITIONS);
        if (isStopped()) return;
        await client.connect();
        return;
      } catch (error) {
        const failure = describeFailure(error);
        failed(failure.message, failure.unauthorized ? 'failed' : 'starting');
        if (failure.unauthorized) {
          log.error(
            { ...failure },
            'Discord refused the bot token: check DISCORD_TOKEN_FILE, then restart',
          );
          await client.destroy();
          return;
        }
        const waitMs = START_RETRY_MS[Math.min(attempt, START_RETRY_MS.length - 1)] ?? 0;
        log.warn(
          { ...failure, retryInSeconds: waitMs / 1000 },
          'Discord bot could not start, will try again',
        );
        await sleep(waitMs);
      }
    }
  };

  const started = start();

  return {
    started,
    status: () => state,
    async fetchServer() {
      if (state.connection !== 'connected') return null;
      return client.fetchServer(guildId);
    },
    async fetchTextChannels() {
      if (state.connection !== 'connected') return null;
      return client.fetchTextChannels(guildId);
    },
    async postTest(channelId, channelName) {
      if (state.connection !== 'connected') return false;
      await client.postMessage(channelId, testPost(channelName));
      return true;
    },
    sendPosts: () => sender.run(),
    async stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(postTimer);
      for (const timer of removals) clearTimeout(timer);
      removals.clear();
      await client.destroy();
    },
  };
}
