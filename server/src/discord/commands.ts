import { BRANDING } from '@fireside/shared';
import { systemClock, type Clock } from '../auth/api-keys.js';
import type { HardLimiter } from '../auth/login-limiter.js';
import type { Db } from '../db/index.js';
import { inviteUrl } from '../users/invites.js';
import { anyPasswordSet } from '../users/users.js';
import { SERVER_VERSION } from '../version.js';
import {
  ApplicationCommandOptionType,
  ComponentType,
  TextInputStyle,
  type CommandDefinitions,
  type CommandInteraction,
  type Interaction,
  type ModalDefinition,
  type ModalSubmission,
} from './client.js';
import { createDiscordInvite } from './join.js';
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

export interface CommandContext {
  db: Db;
  /** `PUBLIC_URL`, for links to the dashboard, or `null`. */
  publicUrl: string | null;
  /** Wrong link codes, per Discord user. */
  linkLimiter: HardLimiter;
  /** Join links made, per Discord user. */
  joinLimiter: WindowLimiter;
  /** `MAX_USERS`, or `null`. */
  maxUsers: number | null;
  now?: Clock;
}

export type Answer = { kind: 'message'; content: string } | { kind: 'form'; form: ModalDefinition };

const message = (content: string): Answer => ({ kind: 'message', content });

const LINK_MINUTES = String(LINK_CODE_TTL_MS / 60_000);

/** Where a user finds their link code, with a link when the dashboard has a public address. */
export function linkCodeHint(publicUrl: string | null): string {
  const where = `Find your code in ${BRANDING.displayName}: Settings → Profile → Discord → Link Discord account.`;
  return publicUrl === null ? where : `${where}\n${publicUrl}/settings`;
}

/** A username in an answer. Usernames are `a–z`, digits, `.`, `-` and `_`. */
const name = (username: string) => `\`${username}\``;

interface Subcommand {
  name: string;
  /** Shown in Discord's command picker. At most 100 characters. */
  description: string;
  options?: { name: string; description: string; required: boolean }[];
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
      return message(
        [
          `Here's your invite link. It's only for you: anyone with it can make a user, so don't share it.`,
          inviteUrl(publicUrl, 'invite', result.token),
          `It works once, until ${discordTime(result.expiresAt, 'f')} (${discordTime(result.expiresAt, 'R')}). Choose a username and password there. Your new user is linked to this Discord account.${replaced}`,
        ].join('\n'),
      );
    }
    case 'already_linked':
      return message(
        `You already have a user: ${name(result.username)}. Log in at ${publicUrl}. Forgot your password? Ask the admin.`,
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

/** The answer to a form, or `null` for a form the bot doesn't have. */
export function answerForm(submission: ModalSubmission, context: CommandContext): Answer | null {
  if (submission.formId !== LINK_FORM_ID) return null;
  rememberNames(submission, context);
  return linkWithCode(submission, submission.fields[LINK_FORM_FIELD] ?? '', context);
}
