/* eslint-disable no-restricted-imports -- the one place the server may reach Discord (docs/decisions/0023-discord-bot-through-one-gateway-module.md) */
import {
  Client,
  GatewayDispatchEvents,
  GatewayIntentBits,
  InteractionType,
  MessageFlags,
  type RESTPutAPIApplicationGuildCommandsJSONBody,
} from '@discordjs/core';
import { REST } from '@discordjs/rest';
import { WebSocketManager, WebSocketShardEvents } from '@discordjs/ws';
export { ApplicationCommandOptionType } from '@discordjs/core';
/* eslint-enable no-restricted-imports -- only the imports above are exempt */
import { BRANDING } from '@fireside/shared';
import { SERVER_VERSION } from '../version.js';

// The only module in the server that talks to Discord (ESLint bans the
// Discord libraries and `ws` everywhere else in server/). It opens one gateway
// connection out, with only the `Guilds` intent, and makes REST calls. The
// bot logic (bot.ts) only sees the small `DiscordClient` interface below, so
// tests use a fake and never reach Discord.

/** Slash command definitions, in Discord's own format. */
export type CommandDefinitions = RESTPutAPIApplicationGuildCommandsJSONBody;

/** A slash command someone used. Never logged: the token answers it. */
export interface CommandInteraction {
  id: string;
  /** Lets the bot answer this interaction for 15 minutes. A secret. */
  token: string;
  /** `null` in a DM. */
  guildId: string | null;
  /** The command's name, e.g. `fireside`. */
  command: string;
  /** The subcommand, e.g. `status`, or `null`. */
  subcommand: string | null;
}

export interface DiscordClientEvents {
  /** Connected (a new session). The servers the bot is in, by ID. */
  ready(guildIds: string[]): void;
  /** The bot was added to a server, or a server became available. */
  guildAvailable(guildId: string): void;
  command(interaction: CommandInteraction): void;
  /** A problem in the connection. The client reconnects by itself unless `fatal`. */
  connectionError(error: DiscordFailure): void;
}

export interface DiscordClient {
  /** The application ID, read from Discord. */
  fetchApplicationId(): Promise<string>;
  /** Replaces every command of the application in one server. */
  setGuildCommands(
    applicationId: string,
    guildId: string,
    commands: CommandDefinitions,
  ): Promise<void>;
  /** Opens the gateway connection. Resolves once it is being opened. */
  connect(): Promise<void>;
  /** Answers a command with a message only the person who used it sees. */
  replyPrivately(interaction: CommandInteraction, content: string): Promise<void>;
  leaveGuild(guildId: string): Promise<void>;
  /** Closes the connection. Safe to call more than once. */
  destroy(): Promise<void>;
}

/**
 * A failure as it may be logged: a short reason, the HTTP status or gateway
 * close code, and nothing from the request (it may hold the token, an
 * interaction token or a secret answer).
 */
export interface DiscordFailure {
  message: string;
  status: number | null;
  /** The token was refused: retrying won't help. */
  unauthorized: boolean;
  /** The connection was closed for good. */
  fatal: boolean;
}

const SAFE_CODE = /^[A-Z][A-Z0-9_]{1,40}$/;

// The gateway's errors for closes it doesn't recover from (@discordjs/ws).
const GATEWAY_ERRORS = new Set([
  'Authentication failed',
  'Invalid shard',
  'Sharding is required',
  'Used an invalid API version',
  'Used invalid intents',
  'Used disallowed intents',
]);

/** Turns any error from the Discord libraries into a `DiscordFailure`. */
export function describeFailure(error: unknown): DiscordFailure {
  // An HTTP answer from Discord (DiscordAPIError, HTTPError): its status and,
  // for API errors, Discord's numeric error code.
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  if (typeof status === 'number') {
    const detail = typeof code === 'number' ? ` (code ${String(code)})` : '';
    const unauthorized = status === 401;
    return {
      message: `Discord answered ${String(status)}${detail}`,
      status,
      unauthorized,
      fatal: unauthorized,
    };
  }
  // A network error: only its code, like ECONNRESET, from the error or its cause.
  for (const candidate of [error, (error as { cause?: unknown } | null)?.cause]) {
    const candidateCode = (candidate as { code?: unknown } | null | undefined)?.code;
    if (typeof candidateCode === 'string' && SAFE_CODE.test(candidateCode)) {
      return {
        message: `Network error ${candidateCode}`,
        status: null,
        unauthorized: false,
        fatal: false,
      };
    }
  }
  // The gateway's own errors have fixed messages (never request content).
  if (error instanceof Error && GATEWAY_ERRORS.has(error.message)) {
    const unauthorized = error.message === 'Authentication failed';
    return { message: `Gateway: ${error.message}`, status: null, unauthorized, fatal: true };
  }
  return { message: 'Unknown error', status: null, unauthorized: false, fatal: false };
}

/** Creates the real client. Nothing connects until `connect` is called. */
export function createDiscordClient(token: string, events: DiscordClientEvents): DiscordClient {
  const rest = new REST({
    version: '10',
    // Discord's format comes first (`DiscordBot (url, version)`), then ours.
    userAgentAppendix: `${BRANDING.displayName}/${SERVER_VERSION}`,
  }).setToken(token);
  const gateway = new WebSocketManager({ token, intents: GatewayIntentBits.Guilds, rest });
  const client = new Client({ rest, gateway });
  let destroyed = false;

  // Without a listener an 'error' event would throw and stop the process.
  gateway.on(WebSocketShardEvents.Error, (error) => {
    events.connectionError(describeFailure(error));
  });

  client.on(GatewayDispatchEvents.Ready, ({ data }) => {
    events.ready(data.guilds.map((guild) => guild.id));
  });
  client.on(GatewayDispatchEvents.GuildCreate, ({ data }) => {
    events.guildAvailable(data.id);
  });
  client.on(GatewayDispatchEvents.InteractionCreate, ({ data }) => {
    if (data.type !== InteractionType.ApplicationCommand) return;
    const options = 'options' in data.data ? (data.data.options ?? []) : [];
    events.command({
      id: data.id,
      token: data.token,
      guildId: data.guild_id ?? null,
      command: data.data.name,
      subcommand: options[0]?.name ?? null,
    });
  });

  return {
    async fetchApplicationId() {
      return (await client.api.applications.getCurrent()).id;
    },
    async setGuildCommands(applicationId, guildId, commands) {
      await client.api.applicationCommands.bulkOverwriteGuildCommands(
        applicationId,
        guildId,
        commands,
      );
    },
    async connect() {
      await gateway.connect();
    },
    async replyPrivately(interaction, content) {
      await client.api.interactions.reply(interaction.id, interaction.token, {
        content,
        flags: MessageFlags.Ephemeral,
        // Never ping anyone, whatever the content.
        allowed_mentions: { parse: [] },
      });
    },
    async leaveGuild(guildId) {
      await client.api.users.leaveGuild(guildId);
    },
    async destroy() {
      if (destroyed) return;
      destroyed = true;
      await gateway.destroy();
    },
  };
}
