import { BRANDING } from '@fireside/shared';
import { MAX_KEY_NAME_LENGTH, systemClock, type Clock } from '../auth/api-keys.js';
import type { HardLimiter } from '../auth/login-limiter.js';
import type { Db } from '../db/index.js';
import { inviteUrl } from '../users/invites.js';
import { anyPasswordSet } from '../users/users.js';
import { SERVER_VERSION } from '../version.js';
import {
  ApplicationCommandOptionType,
  ComponentType,
  TextInputStyle,
  type AutocompleteRequest,
  type ButtonPress,
  type CommandDefinitions,
  type CommandInteraction,
  type Interaction,
  type MessageComponents,
  type ModalDefinition,
  type ModalSubmission,
  type OptionChoice,
} from './client.js';
import {
  apiKeyRefusal,
  discordApiKey,
  discordPasswordReset,
  type ApiKeyRefusal,
} from './account.js';
import { createDiscordInvite } from './join.js';
import { postsCommand, postsMenuPress, postsSuggestions } from './posts-command.js';
import {
  linkedUser,
  LINK_CODE_TTL_MS,
  refreshDiscordNames,
  unlinkDiscordUser,
  useLinkCode,
} from './links.js';
import type { WindowLimiter } from './window-limiter.js';

// The slash commands, all under one command named after the product
// (`/fireside status`). Each subcommand has a definition, sent to Discord when
// the bot starts, and a handler that returns the answer: a message or a form.
// Answers are only shown to the person who asked (see bot.ts).

export const COMMAND_NAME = BRANDING.shortName;
/** The ID of the form `/fireside link` opens without a code. */
export const LINK_FORM_ID = `${COMMAND_NAME}:link`;
/** The ID of the code field in that form. */
export const LINK_FORM_FIELD = 'code';
/** The ID of the form `/fireside api-key` opens. */
export const KEY_FORM_ID = `${COMMAND_NAME}:api-key`;
/** The ID of the key name field in that form. */
export const KEY_FORM_FIELD = 'name';

export interface CommandContext {
  db: Db;
  /** `PUBLIC_URL`, for links to the dashboard, or `null`. */
  publicUrl: string | null;
  /** Wrong link codes, per Discord user. */
  linkLimiter: HardLimiter;
  /** Join links made, per Discord user. */
  joinLimiter: WindowLimiter;
  /** Password reset links made, per Discord user. */
  resetLimiter: WindowLimiter;
  /** API keys made, per Discord user. */
  keyLimiter: WindowLimiter;
  /** `MAX_USERS`, or `null`. */
  maxUsers: number | null;
  now?: Clock;
}

export type Answer =
  /**
   * `secret`: holds an invite link, a reset link or an API key. It gets an "I've copied it"
   * button and is deleted after `SECRET_ANSWER_MINUTES` (bot.ts).
   * `components`: a menu or buttons under the message.
   */
  | { kind: 'message'; content: string; secret?: boolean; components?: MessageComponents }
  | { kind: 'form'; form: ModalDefinition }
  /** Changes the message whose menu or button was used. */
  | { kind: 'update'; content: string; components: MessageComponents };

/** How long an answer with a secret stays in Discord. */
export const SECRET_ANSWER_MINUTES = 5;
const DISAPPEARS = `This message disappears in ${String(SECRET_ANSWER_MINUTES)} minutes, or when you press "I've copied it".`;

const secret = (content: string): Answer => ({
  kind: 'message',
  content: `${content}\n${DISAPPEARS}`,
  secret: true,
});

const message = (content: string): Answer => ({ kind: 'message', content });

const LINK_MINUTES = String(LINK_CODE_TTL_MS / 60_000);

/** Where a user finds their link code, with a link when the dashboard has a public address. */
export function linkCodeHint(publicUrl: string | null): string {
  const where = `Find your code in ${BRANDING.displayName}: Settings → Profile → Discord → Link Discord account.`;
  return publicUrl === null ? where : `${where}\n${publicUrl}/settings`;
}

/** A username in an answer. Usernames are `a–z`, digits, `.`, `-` and `_`. */
const name = (username: string) => `\`${username}\``;

/** A text option. Either Discord asks the bot for suggestions, or it has fixed choices (or neither). */
type SubcommandOption = { name: string; description: string; required: boolean } & (
  | { /** Suggestions while typing, from `answerAutocomplete`. */ autocomplete: true }
  | { choices?: OptionChoice[] }
);

interface Subcommand {
  name: string;
  /** Shown in Discord's command picker. At most 100 characters. */
  description: string;
  options?: SubcommandOption[];
  answer(interaction: CommandInteraction, context: CommandContext): Answer;
}

const SUBCOMMANDS: readonly Subcommand[] = [
  {
    name: 'status',
    description: `Check that ${BRANDING.displayName} is up, and whether you're linked`,
    answer(interaction, { db }) {
      const up = `${BRANDING.displayName} ${SERVER_VERSION} is up and connected to Discord.`;
      const user = interaction.userId === null ? undefined : linkedUser(db, interaction.userId);
      if (!user) return message(`${up}\nYou're not linked. Use \`/${COMMAND_NAME} link\` to link.`);
      const disabled = user.disabled ? ' That user is deactivated.' : '';
      return message(`${up}\nYou're linked to the user ${name(user.username)}.${disabled}`);
    },
  },
  {
    name: 'link',
    description: `Link your Discord account to your ${BRANDING.displayName} user`,
    options: [
      {
        name: 'code',
        description: `The code from ${BRANDING.displayName}: Settings → Profile → Discord`,
        required: false,
      },
    ],
    answer(interaction, context) {
      const code = interaction.options.code;
      if (code === undefined || code.trim() === '')
        return { kind: 'form', form: linkForm(context) };
      return linkWithCode(interaction, code, context);
    },
  },
  {
    name: 'join',
    description: `Get a link to make your own ${BRANDING.displayName} user`,
    answer(interaction, context) {
      return join(interaction, context);
    },
  },
  {
    name: 'reset-password',
    description: `Get a link to choose a new password for your ${BRANDING.displayName} user`,
    answer(interaction, context) {
      return resetPassword(interaction, context);
    },
  },
  {
    name: 'api-key',
    description: `Create an API key for the RuneLite plugin, if the admin allows it`,
    answer(interaction, context) {
      if (interaction.userId === null) return message(WHO);
      const refusal = apiKeyRefusal(context.db, interaction.userId);
      if (refusal) return message(apiKeyRefusalText(refusal));
      const wait = waitText(context.keyLimiter, interaction.userId, 'keys');
      if (wait !== null) return message(wait);
      return { kind: 'form', form: keyForm((context.now ?? systemClock)()) };
    },
  },
  {
    name: 'posts',
    description: 'Turn posts in Discord on or off for your OSRS accounts, and see what is posted',
    options: [
      {
        name: 'account',
        description: 'One of your OSRS accounts, or All accounts',
        required: false,
        autocomplete: true,
      },
      {
        name: 'enabled',
        description: 'Turn posts on or off. Leave it out to see the status',
        required: false,
        choices: [
          { name: 'on', value: 'on' },
          { name: 'off', value: 'off' },
        ],
      },
    ],
    answer(interaction, context) {
      return postsCommand(interaction, context);
    },
  },
  {
    name: 'unlink',
    description: `Unlink your Discord account from ${BRANDING.displayName}`,
    answer(interaction, { db, now }) {
      if (interaction.userId === null) return message("You're not linked.");
      const user = unlinkDiscordUser(db, interaction.userId, now);
      return message(
        user === null ? "You're not linked." : `Unlinked from the user ${name(user.username)}.`,
      );
    },
  },
];

function linkForm({ publicUrl }: CommandContext): ModalDefinition {
  return {
    custom_id: LINK_FORM_ID,
    title: `Link your ${BRANDING.displayName} user`,
    components: [
      { type: ComponentType.TextDisplay, content: linkCodeHint(publicUrl) },
      {
        type: ComponentType.Label,
        label: 'Link code',
        description: `Works once, for ${LINK_MINUTES} minutes`,
        component: {
          type: ComponentType.TextInput,
          custom_id: LINK_FORM_FIELD,
          style: TextInputStyle.Short,
          placeholder: 'ABCD-EFGH',
          min_length: 8,
          max_length: 12,
          required: true,
        },
      },
    ],
  };
}

function linkWithCode(
  { userId, names }: Interaction,
  code: string,
  context: CommandContext,
): Answer {
  if (userId === null) return message("Couldn't tell who you are. Try again.");
  const attempt = context.linkLimiter.begin(`discord:${userId}`);
  if (attempt.status === 'blocked') {
    const minutes = Math.ceil(attempt.retryAfterSeconds / 60);
    return message(
      `Too many wrong codes. Try again in ${String(minutes)} minute${minutes === 1 ? '' : 's'}.`,
    );
  }
  const result = useLinkCode(context.db, code, userId, context.now ?? systemClock, names);
  attempt.finish(result.status !== 'invalid_code');
  switch (result.status) {
    case 'linked':
      return message(
        `Linked to the user ${name(result.username)}. Unlink with \`/${COMMAND_NAME} unlink\`.`,
      );
    case 'invalid_code':
      return message(
        `That code doesn't work: it's wrong, used, or more than ${LINK_MINUTES} minutes old.\n${linkCodeHint(context.publicUrl)}`,
      );
    case 'discord_user_linked':
      return message(
        `Your Discord account is already linked to the user ${name(result.username)}. Use \`/${COMMAND_NAME} unlink\` first.`,
      );
    case 'user_unavailable':
      return message('That user is already linked to another Discord account, or is deactivated.');
  }
}

/** A time in Discord's own format: shown in each reader's own time zone. */
const discordTime = (iso: string, style: 'f' | 'R') =>
  `<t:${String(Math.floor(Date.parse(iso) / 1000))}:${style}>`;

const JOIN_OFF = `Joining through Discord isn't turned on for this ${BRANDING.displayName} server.`;

function join(interaction: CommandInteraction, context: CommandContext): Answer {
  const { db, publicUrl, userId } = { ...context, userId: interaction.userId };
  // Invites need login mode, and a public address for the link.
  if (publicUrl === null || !anyPasswordSet(db)) return message(JOIN_OFF);
  if (userId === null) return message("Couldn't tell who you are. Try again.");
  const key = `discord:${userId}`;
  const wait = context.joinLimiter.waitSeconds(key);
  if (wait > 0) {
    const minutes = Math.ceil(wait / 60);
    return message(
      `You've asked for several links in the last hour. Try again in ${String(minutes)} minute${minutes === 1 ? '' : 's'}.`,
    );
  }
  const result = createDiscordInvite(db, {
    discordUserId: userId,
    names: interaction.names,
    memberRoleIds: interaction.memberRoleIds,
    maxUsers: context.maxUsers,
    now: (context.now ?? systemClock)(),
  });
  switch (result.status) {
    case 'created': {
      context.joinLimiter.record(key);
      const replaced = result.replaced ? '\nThe link you got before no longer works.' : '';
      return secret(
        [
          `Here's your invite link. It's only for you: anyone with it can make a user, so don't share it.`,
          inviteUrl(publicUrl, 'invite', result.token),
          `It works once, until ${discordTime(result.expiresAt, 'f')} (${discordTime(result.expiresAt, 'R')}). Choose a username and password there. Your new user is linked to this Discord account.${replaced}`,
        ].join('\n'),
      );
    }
    case 'already_linked':
      return message(
        `You already have a user: ${name(result.username)}. Log in at ${publicUrl}. Forgot your password? Use \`/${COMMAND_NAME} reset-password\`.`,
      );
    case 'no_roles_chosen':
      return message(`${JOIN_OFF} The admin hasn't chosen who can join yet.`);
    case 'missing_role':
      return message("You don't have a role that can join. Ask the admin.");
    case 'too_many_invites':
      return message(
        'There are too many open invites right now. Try again later, or ask the admin.',
      );
    case 'user_limit':
      return message('This server has no room for more users. Ask the admin.');
  }
}

const WHO = "Couldn't tell who you are. Try again.";
const NOT_LINKED = `You're not linked. Use \`/${COMMAND_NAME} link\` to link your ${BRANDING.displayName} user first.`;
const DISABLED = 'Your user is deactivated. Ask the admin.';

/** "Try again in N minutes" once `limiter` is full for this Discord user, or `null`. */
function waitText(limiter: WindowLimiter, userId: string, what: string): string | null {
  const wait = limiter.waitSeconds(`discord:${userId}`);
  if (wait <= 0) return null;
  const minutes = Math.ceil(wait / 60);
  return `You've asked for several ${what} in the last hour. Try again in ${String(minutes)} minute${minutes === 1 ? '' : 's'}.`;
}

const RESET_OFF = `Password reset links through Discord aren't turned on for this ${BRANDING.displayName} server.`;

function resetPassword(interaction: CommandInteraction, context: CommandContext): Answer {
  const { db, publicUrl } = context;
  // A reset link needs login mode, and a public address for the link.
  if (publicUrl === null || !anyPasswordSet(db)) return message(RESET_OFF);
  const userId = interaction.userId;
  if (userId === null) return message(WHO);
  const wait = waitText(context.resetLimiter, userId, 'links');
  if (wait !== null) return message(wait);
  const result = discordPasswordReset(db, {
    discordUserId: userId,
    now: (context.now ?? systemClock)(),
  });
  switch (result.status) {
    case 'created': {
      context.resetLimiter.record(`discord:${userId}`);
      const lines = [
        `Here's a link to choose a new password for ${name(result.username)}. It's only for you: don't share it.`,
        inviteUrl(publicUrl, 'password_reset', result.token),
        `It works once, until ${discordTime(result.expiresAt, 'f')} (${discordTime(result.expiresAt, 'R')}).`,
      ];
      if (result.twoFactor) lines.push('You also need a code from your authenticator app.');
      if (result.replaced) lines.push('The link you got before no longer works.');
      return secret(lines.join('\n'));
    }
    case 'not_linked':
      return message(NOT_LINKED);
    case 'disabled':
      return message(DISABLED);
    case 'admin_without_two_factor':
      return message(
        `Admins only get a reset link here with two-factor authentication on. Use the dashboard, or \`pnpm cli users set-password\` on the server.`,
      );
  }
}

function apiKeyRefusalText(refusal: ApiKeyRefusal): string {
  switch (refusal.status) {
    case 'off':
      return `The admin hasn't turned on API keys through Discord. Create one in ${BRANDING.displayName}: Settings → API keys.`;
    case 'not_linked':
      return NOT_LINKED;
    case 'disabled':
      return DISABLED;
    case 'not_allowed':
      return "Your user isn't allowed to create API keys. Ask the admin.";
  }
}

function keyForm(now: Date): ModalDefinition {
  return {
    custom_id: KEY_FORM_ID,
    title: 'New API key',
    components: [
      {
        type: ComponentType.TextDisplay,
        content:
          'The key is shown once, only to you. It passes through Discord, so revoke it if anyone else may have seen it.',
      },
      {
        type: ComponentType.Label,
        label: 'Name',
        description: 'Which PC or setup it is for, e.g. Main PC',
        component: {
          type: ComponentType.TextInput,
          custom_id: KEY_FORM_FIELD,
          style: TextInputStyle.Short,
          value: `Discord ${now.toISOString().slice(0, 10)}`,
          max_length: MAX_KEY_NAME_LENGTH,
          required: true,
        },
      },
    ],
  };
}

function apiKey(submission: ModalSubmission, context: CommandContext): Answer {
  const userId = submission.userId;
  if (userId === null) return message(WHO);
  const wait = waitText(context.keyLimiter, userId, 'keys');
  if (wait !== null) return message(wait);
  const result = discordApiKey(context.db, {
    discordUserId: userId,
    name: submission.fields[KEY_FORM_FIELD] ?? '',
    now: (context.now ?? systemClock)(),
  });
  switch (result.status) {
    case 'created':
      context.keyLimiter.record(`discord:${userId}`);
      return secret(
        [
          `Here's your API key "${result.name}". It's shown only this once: paste it into the ${BRANDING.displayName} plugin in RuneLite now.`,
          `\`\`\`\n${result.key}\n\`\`\``,
          `It passed through Discord. If anyone else may have seen it, revoke it in ${BRANDING.displayName}: Settings → API keys.`,
        ].join('\n'),
      );
    case 'invalid_name':
      return message(`${result.message}. Try \`/${COMMAND_NAME} api-key\` again.`);
    case 'too_many_keys':
      return message(result.message);
    default:
      return message(apiKeyRefusalText(result));
  }
}

export const COMMAND_DEFINITIONS: CommandDefinitions = [
  {
    name: COMMAND_NAME,
    description: BRANDING.displayName,
    options: SUBCOMMANDS.map(({ name: subcommand, description, options = [] }) => ({
      type: ApplicationCommandOptionType.Subcommand,
      name: subcommand,
      description,
      options: options.map((option) => ({
        type: ApplicationCommandOptionType.String,
        ...option,
      })),
    })),
  },
];

/**
 * Keeps a linked user's Discord names up to date, so the admin sees who owns
 * the user as they are called now (docs/discord.md).
 */
function rememberNames({ userId, names }: Interaction, { db }: CommandContext): void {
  if (userId !== null) refreshDiscordNames(db, userId, names);
}

/** The answer to a command, or `null` for a command the bot doesn't have. */
export function answerCommand(
  interaction: CommandInteraction,
  context: CommandContext,
): Answer | null {
  if (interaction.command !== COMMAND_NAME) return null;
  rememberNames(interaction, context);
  return (
    SUBCOMMANDS.find(({ name: n }) => n === interaction.subcommand)?.answer(interaction, context) ??
    null
  );
}

/**
 * The answer to a menu choice or button press, or `null` for one the bot
 * doesn't have. ("I've copied it" is handled in bot.ts.)
 */
export function answerPress(press: ButtonPress, context: CommandContext): Answer | null {
  rememberNames(press, context);
  return postsMenuPress(press, context);
}

/** Suggestions for an option being typed. Empty for anything the bot doesn't suggest. */
export function answerAutocomplete(
  request: AutocompleteRequest,
  context: CommandContext,
): OptionChoice[] {
  if (request.command !== COMMAND_NAME || request.subcommand !== 'posts') return [];
  return postsSuggestions(request, context);
}

/** The answer to a form, or `null` for a form the bot doesn't have. */
export function answerForm(submission: ModalSubmission, context: CommandContext): Answer | null {
  if (submission.formId !== LINK_FORM_ID && submission.formId !== KEY_FORM_ID) return null;
  rememberNames(submission, context);
  if (submission.formId === KEY_FORM_ID) return apiKey(submission, context);
  return linkWithCode(submission, submission.fields[LINK_FORM_FIELD] ?? '', context);
}
