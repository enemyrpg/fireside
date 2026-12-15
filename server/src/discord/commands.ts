import { BRANDING } from '@fireside/shared';
import { SERVER_VERSION } from '../version.js';
import {
  ApplicationCommandOptionType,
  type CommandDefinitions,
  type CommandInteraction,
} from './client.js';

// The slash commands, all under one command named after the product
// (`/fireside status`). Each subcommand has a definition, sent to Discord when
// the bot starts, and a handler that returns the answer. Answers are only
// shown to the person who asked (see bot.ts).

export const COMMAND_NAME = BRANDING.shortName;

interface Subcommand {
  name: string;
  /** Shown in Discord's command picker. At most 100 characters. */
  description: string;
  answer(): string;
}

const SUBCOMMANDS: readonly Subcommand[] = [
  {
    name: 'status',
    description: `Check that ${BRANDING.displayName} is up`,
    answer: () => `${BRANDING.displayName} ${SERVER_VERSION} is up and connected to Discord.`,
  },
];

export const COMMAND_DEFINITIONS: CommandDefinitions = [
  {
    name: COMMAND_NAME,
    description: BRANDING.displayName,
    options: SUBCOMMANDS.map(({ name, description }) => ({
      type: ApplicationCommandOptionType.Subcommand,
      name,
      description,
    })),
  },
];

/** The answer to a command, or `null` for a command the bot doesn't have. */
export function answerCommand(interaction: CommandInteraction): string | null {
  if (interaction.command !== COMMAND_NAME) return null;
  return SUBCOMMANDS.find(({ name }) => name === interaction.subcommand)?.answer() ?? null;
}
