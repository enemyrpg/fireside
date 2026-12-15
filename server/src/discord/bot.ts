import type { DiscordConfig } from '../config.js';
import type { JobLogger } from '../jobs/session-timeout.js';
import {
  createDiscordClient,
  describeFailure,
  type CommandInteraction,
  type DiscordClient,
  type DiscordClientEvents,
} from './client.js';
import { answerCommand, COMMAND_DEFINITIONS } from './commands.js';
import { readTokenFile, type TokenResult } from './token.js';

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

export interface DiscordBotOptions {
  config: DiscordConfig;
  log: JobLogger;
  /** Tests pass a fake. Nothing else may. */
  createClient?: (token: string, events: DiscordClientEvents) => DiscordClient;
  readToken?: (path: string) => TokenResult;
  sleep?: (ms: number) => Promise<void>;
}

export interface DiscordBot {
  /** Resolves once the first start attempt is over (tests). */
  readonly started: Promise<void>;
  /** Closes the connection. Safe to call more than once. */
  stop(): Promise<void>;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    // Never keeps the process alive on its own.
    setTimeout(resolve, ms).unref();
  });

const NOTHING: DiscordBot = { started: Promise.resolve(), stop: () => Promise.resolve() };

export function startDiscordBot({
  config,
  log,
  createClient = createDiscordClient,
  readToken = readTokenFile,
  sleep = defaultSleep,
}: DiscordBotOptions): DiscordBot {
  const guildId = config.guildId;
  if (!config.enabled || guildId === null) return NOTHING;

  const token = readToken(config.tokenFile);
  if (!token.ok) {
    log.warn({}, `Discord bot not started: ${token.problem}. See docs/discord.md`);
    return NOTHING;
  }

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

  const reply = (interaction: CommandInteraction, content: string) => {
    client.replyPrivately(interaction, content).catch((error: unknown) => {
      log.warn({ ...describeFailure(error) }, 'Discord bot could not answer a command');
    });
  };

  const events: DiscordClientEvents = {
    ready(guildIds) {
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
      reply(interaction, answerCommand(interaction) ?? UNKNOWN_COMMAND_ANSWER);
    },
    connectionError(failure) {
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

  const start = async () => {
    for (let attempt = 0; !isStopped(); attempt += 1) {
      try {
        const applicationId = config.applicationId ?? (await client.fetchApplicationId());
        if (isStopped()) return;
        await client.setGuildCommands(applicationId, guildId, COMMAND_DEFINITIONS);
        if (isStopped()) return;
        await client.connect();
        return;
      } catch (error) {
        const failure = describeFailure(error);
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
    async stop() {
      if (stopped) return;
      stopped = true;
      await client.destroy();
    },
  };
}
