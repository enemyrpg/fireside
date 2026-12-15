/* eslint-disable no-restricted-imports -- the one place the server may reach Discord (docs/decisions/0023-discord-bot-through-one-gateway-module.md) */
import {
  ButtonStyle,
  ChannelType,
  Client,
  ComponentType as CoreComponentType,
  GatewayDispatchEvents,
  GatewayIntentBits,
  InteractionType,
  MessageFlags,
  type APIActionRowComponent,
  type APIApplicationCommandInteractionDataOption,
  type APIComponentInMessageActionRow,
  type APIInteraction,
  type APIModalInteractionResponseCallbackData,
  type APIModalSubmitInteraction,
  type RESTPutAPIApplicationGuildCommandsJSONBody,
} from '@discordjs/core';
import { REST } from '@discordjs/rest';
import { WebSocketManager, WebSocketShardEvents } from '@discordjs/ws';
export {
  ApplicationCommandOptionType,
  ButtonStyle,
  ComponentType,
  TextInputStyle,
} from '@discordjs/core';
/* eslint-enable no-restricted-imports -- only the imports above are exempt */
import { BRANDING, MAX_DISCORD_NAME_LENGTH } from '@fireside/shared';
import { SERVER_VERSION } from '../version.js';

// The only module in the server that talks to Discord (ESLint bans the
// Discord libraries and `ws` everywhere else in server/). It opens one gateway
// connection out, with only the `Guilds` intent, and makes REST calls. The
// bot logic (bot.ts) only sees the small `DiscordClient` interface below, so
// tests use a fake and never reach Discord.

/** Slash command definitions, in Discord's own format. */
export type CommandDefinitions = RESTPutAPIApplicationGuildCommandsJSONBody;

/** A form the bot can open (a Discord modal), in Discord's own format. */
export type ModalDefinition = APIModalInteractionResponseCallbackData;

/** Menus and buttons under an answer, in Discord's own format. */
export type MessageComponents = APIActionRowComponent<APIComponentInMessageActionRow>[];

/** A suggestion for an option while someone types it (autocomplete). */
export interface OptionChoice {
  /** Shown in Discord. At most 100 characters. */
  name: string;
  /** Sent back as the option's value. At most 100 characters. */
  value: string;
}

/** What every interaction has. Never logged: the token answers it. */
export interface Interaction {
  id: string;
  /** Lets the bot answer this interaction for 15 minutes. A secret. */
  token: string;
  /** `null` in a DM. */
  guildId: string | null;
  /** The Discord user who did it. Personal data: never logged. */
  userId: string | null;
  /** That user's roles in the server, as Discord sent them. Empty in a DM. */
  memberRoleIds: string[];
  /** That user's names, as Discord sent them. Personal data: never logged. */
  names: DiscordNames | null;
}

/** A Discord user's names, cut to `MAX_DISCORD_NAME_LENGTH`. */
export interface DiscordNames {
  /** The unique username (`@handle`). */
  username: string;
  /** Their nickname in the server, else their display name, or `null`. */
  displayName: string | null;
}

/** A slash command someone used. */
export interface CommandInteraction extends Interaction {
  /** The command's name, e.g. `fireside`. */
  command: string;
  /** The subcommand, e.g. `status`, or `null`. */
  subcommand: string | null;
  /** The subcommand's text options, by name. May hold a secret (a link code). */
  options: Record<string, string>;
}

/** Someone typing an option that has suggestions (autocomplete). */
export interface AutocompleteRequest extends CommandInteraction {
  /** The option being typed. Its text so far is in `options`. */
  focused: string;
}

/** A button someone pressed, or a menu choice they made, on one of the bot's answers. */
export interface ButtonPress extends Interaction {
  /** The button's or menu's ID, as the bot set it. */
  buttonId: string;
  /** What was chosen in a menu; empty for a button. */
  values: string[];
}

/** The ID of the button that removes an answer holding a secret. */
export const HIDE_BUTTON_ID = `${BRANDING.shortName}:hide`;

/** A form (modal) someone sent. */
export interface ModalSubmission extends Interaction {
  /** The form's ID, as the bot set it. */
  formId: string;
  /** The text fields, by their ID. May hold a secret (a link code). */
  fields: Record<string, string>;
}

export interface DiscordClientEvents {
  /** Connected (a new session). The servers the bot is in, by ID. */
  ready(guildIds: string[]): void;
  /** The bot was added to a server, or a server became available. */
  guildAvailable(guildId: string): void;
  command(interaction: CommandInteraction): void;
  modalSubmit(submission: ModalSubmission): void;
  buttonPress(press: ButtonPress): void;
  autocomplete(request: AutocompleteRequest): void;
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
  /** Answers a command by opening a form only the person who used it sees. */
  showForm(interaction: CommandInteraction, form: ModalDefinition): Promise<void>;
  /**
   * Answers a command or form with a message only the person who used it
   * sees. With `hideButton`, the message has an "I've copied it" button
   * (`HIDE_BUTTON_ID`).
   */
  replyPrivately(
    interaction: Interaction,
    content: string,
    options?: { hideButton?: boolean; components?: MessageComponents },
  ): Promise<void>;
  /** Answers a button press or menu choice by changing the message it is on. */
  updatePressedMessage(
    press: ButtonPress,
    content: string,
    components: MessageComponents,
  ): Promise<void>;
  /** Answers an autocomplete request with up to 25 suggestions. */
  suggest(request: AutocompleteRequest, choices: OptionChoice[]): Promise<void>;
  /**
   * Deletes the bot's answer to an interaction, by the interaction's token.
   * Discord allows it for 15 minutes after the interaction.
   */
  deleteAnswer(applicationId: string, interactionToken: string): Promise<void>;
  /** Answers a button press by deleting the message the button is on. */
  deletePressedMessage(applicationId: string, press: ButtonPress): Promise<void>;
  leaveGuild(guildId: string): Promise<void>;
  /** The server's text and announcement channels, in Discord's order. */
  fetchTextChannels(guildId: string): Promise<DiscordChannel[]>;
  /** Posts a message in a channel. Never pings anyone. */
  postMessage(channelId: string, post: ChannelPost): Promise<void>;
  /** Makes an emoji on the bot's own application from a PNG. Resolves to its ID. */
  createEmoji(applicationId: string, name: string, png: Buffer): Promise<string>;
  /** Deletes one of the application's own emojis. */
  deleteEmoji(applicationId: string, emojiId: string): Promise<void>;
  /** The server's name and roles, as Discord has them now. */
  fetchServer(guildId: string): Promise<DiscordServer>;
  /** Closes the connection. Safe to call more than once. */
  destroy(): Promise<void>;
}

/** A channel the bot can be told to post in. */
export interface DiscordChannel {
  id: string;
  name: string;
}

/** A post in a channel: one embed, and the images it shows. */
export interface ChannelPost {
  embed: PostEmbed;
  /** A PNG the embed shows as its thumbnail (`attachment://<name>`). */
  image?: { name: string; png: Buffer };
  /** Small plain text under the embed, next to `footerImage`. */
  footer?: { text: string };
  /** A small PNG in front of the footer; only shown with a `footer`. */
  footerImage?: { name: string; png: Buffer };
  /**
   * A wide PNG under the embed's fields. Discord sizes an embed by its
   * content, and a wide image makes it take the full width.
   */
  banner?: { name: string; png: Buffer };
}

/** The parts of a Discord embed the bot uses. */
export interface PostEmbed {
  title?: string;
  description: string;
  /** 0xRRGGBB. */
  color: number;
  /** ISO 8601: Discord shows it in each reader's own time. */
  timestamp?: string;
  /** Plain text above the title (no markdown or mentions). */
  author?: string;
  /** Labelled values; `inline` ones sit up to three in a row. */
  fields?: { name: string; value: string; inline?: boolean }[];
}

/** A Discord server, for the admin's settings. */
export interface DiscordServer {
  name: string;
  roles: {
    id: string;
    name: string;
    /** Higher is shown first in Discord. */
    position: number;
    /** Belongs to a bot or an integration: nobody can be given it. */
    managed: boolean;
  }[];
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

/** A name as stored: trimmed, cut to length, `null` when empty. */
function cleanName(name: string | null | undefined): string | null {
  const trimmed = name?.trim().slice(0, MAX_DISCORD_NAME_LENGTH).trim();
  // An empty name (only spaces) counts as none.
  if (trimmed === undefined || trimmed === '') return null;
  return trimmed;
}

function interactionNames(data: APIInteraction): DiscordNames | null {
  const user = data.member?.user ?? data.user;
  const username = cleanName(user?.username);
  if (username === null) return null;
  return { username, displayName: cleanName(data.member?.nick) ?? cleanName(user?.global_name) };
}

function interactionBase(data: APIInteraction): Interaction {
  return {
    id: data.id,
    token: data.token,
    guildId: data.guild_id ?? null,
    userId: data.member?.user.id ?? data.user?.id ?? null,
    memberRoleIds: data.member?.roles ?? [],
    names: interactionNames(data),
  };
}

/** The text fields of a form, from rows or labels (Discord sends either). */
function modalFields(data: APIModalSubmitInteraction): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const component of data.data.components) {
    const inner =
      'components' in component
        ? component.components
        : 'component' in component
          ? [component.component]
          : [];
    for (const field of inner) {
      if ('value' in field && typeof field.value === 'string')
        fields[field.custom_id] = field.value;
    }
  }
  return fields;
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
    if (
      data.type === InteractionType.ApplicationCommand ||
      data.type === InteractionType.ApplicationCommandAutocomplete
    ) {
      const options = 'options' in data.data ? (data.data.options ?? []) : [];
      const [subcommand] = options;
      const subOptions: APIApplicationCommandInteractionDataOption[] =
        subcommand !== undefined && 'options' in subcommand ? (subcommand.options ?? []) : [];
      const command: CommandInteraction = {
        ...interactionBase(data),
        command: data.data.name,
        subcommand: subcommand?.name ?? null,
        options: Object.fromEntries(
          subOptions.flatMap((option) =>
            'value' in option && typeof option.value === 'string'
              ? [[option.name, option.value]]
              : [],
          ),
        ),
      };
      if (data.type === InteractionType.ApplicationCommand) {
        events.command(command);
      } else {
        const focused = subOptions.find((option) => 'focused' in option && option.focused);
        if (focused) events.autocomplete({ ...command, focused: focused.name });
      }
    } else if (data.type === InteractionType.MessageComponent) {
      events.buttonPress({
        ...interactionBase(data),
        buttonId: data.data.custom_id,
        values: 'values' in data.data ? data.data.values : [],
      });
    } else if (data.type === InteractionType.ModalSubmit) {
      events.modalSubmit({
        ...interactionBase(data),
        formId: data.data.custom_id,
        fields: modalFields(data),
      });
    }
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
    async showForm(interaction, form) {
      await client.api.interactions.createModal(interaction.id, interaction.token, form);
    },
    async replyPrivately(interaction, content, { hideButton = false, components } = {}) {
      await client.api.interactions.reply(interaction.id, interaction.token, {
        content,
        flags: MessageFlags.Ephemeral,
        // Never ping anyone, whatever the content.
        allowed_mentions: { parse: [] },
        ...(components ? { components } : {}),
        ...(hideButton
          ? {
              components: [
                {
                  type: CoreComponentType.ActionRow,
                  components: [
                    {
                      type: CoreComponentType.Button,
                      style: ButtonStyle.Secondary,
                      label: "I've copied it",
                      custom_id: HIDE_BUTTON_ID,
                    },
                  ],
                },
              ],
            }
          : {}),
      });
    },
    async updatePressedMessage(press, content, components) {
      await client.api.interactions.updateMessage(press.id, press.token, {
        content,
        components,
        allowed_mentions: { parse: [] },
      });
    },
    async suggest(request, choices) {
      await client.api.interactions.createAutocompleteResponse(request.id, request.token, {
        choices: choices.slice(0, 25),
      });
    },
    async deleteAnswer(applicationId, interactionToken) {
      await client.api.interactions.deleteReply(applicationId, interactionToken);
    },
    async deletePressedMessage(applicationId, press) {
      // For a button, '@original' is the message the button is on.
      await client.api.interactions.deferMessageUpdate(press.id, press.token);
      await client.api.interactions.deleteReply(applicationId, press.token);
    },
    async leaveGuild(guildId) {
      await client.api.users.leaveGuild(guildId);
    },
    async fetchTextChannels(guildId) {
      const channels = await client.api.guilds.getChannels(guildId);
      return channels
        .filter(
          (channel) =>
            channel.type === ChannelType.GuildText ||
            channel.type === ChannelType.GuildAnnouncement,
        )
        .map((channel) => ({
          channel,
          position:
            'position' in channel && typeof channel.position === 'number' ? channel.position : 0,
        }))
        .sort((a, b) => a.position - b.position)
        .map(({ channel }) => channel)
        .map((channel) => ({ id: channel.id, name: channel.name }));
    },
    async postMessage(channelId, { embed, image, footer, footerImage, banner }) {
      const icon = footer ? footerImage : undefined;
      const files = [image, icon, banner].flatMap((file) =>
        file ? [{ name: file.name, data: file.png }] : [],
      );
      await client.api.channels.createMessage(channelId, {
        embeds: [
          {
            ...(embed.title !== undefined ? { title: embed.title } : {}),
            description: embed.description,
            color: embed.color,
            ...(embed.timestamp !== undefined ? { timestamp: embed.timestamp } : {}),
            ...(embed.author !== undefined ? { author: { name: embed.author } } : {}),
            ...(embed.fields !== undefined ? { fields: embed.fields } : {}),
            ...(image ? { thumbnail: { url: `attachment://${image.name}` } } : {}),
            ...(banner ? { image: { url: `attachment://${banner.name}` } } : {}),
            ...(footer
              ? {
                  footer: {
                    text: footer.text,
                    ...(icon ? { icon_url: `attachment://${icon.name}` } : {}),
                  },
                }
              : {}),
          },
        ],
        // A mention shows the name but never pings anyone.
        allowed_mentions: { parse: [] },
        ...(files.length > 0 ? { files } : {}),
      });
    },
    async createEmoji(applicationId, name, png) {
      const emoji = await client.api.applications.createEmoji(applicationId, {
        name,
        image: `data:image/png;base64,${png.toString('base64')}`,
      });
      if (!emoji.id) throw new Error('Discord made an emoji without an ID');
      return emoji.id;
    },
    async deleteEmoji(applicationId, emojiId) {
      await client.api.applications.deleteEmoji(applicationId, emojiId);
    },
    async fetchServer(guildId) {
      const guild = await client.api.guilds.get(guildId);
      return {
        name: guild.name,
        roles: guild.roles.map((role) => ({
          id: role.id,
          name: role.name,
          position: role.position,
          managed: role.managed,
        })),
      };
    },
    async destroy() {
      if (destroyed) return;
      destroyed = true;
      await gateway.destroy();
    },
  };
}
