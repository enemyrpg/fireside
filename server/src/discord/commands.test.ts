import { BRANDING } from '@fireside/shared';
import { describe, expect, it } from 'vitest';
import { SERVER_VERSION } from '../version.js';
import { answerCommand, COMMAND_DEFINITIONS, COMMAND_NAME } from './commands.js';

const interaction = (command: string, subcommand: string | null) => ({
  id: '1',
  token: 't',
  guildId: '123456789012345678',
  command,
  subcommand,
});

interface Named {
  name: string;
  description: string;
}

describe('commands', () => {
  it('has one command, named after the product, with valid names and descriptions', () => {
    expect(COMMAND_DEFINITIONS).toHaveLength(1);
    const command = COMMAND_DEFINITIONS[0] as Named & { options?: Named[] };
    expect(command.name).toBe(BRANDING.shortName);
    // Discord's rules: lower case, 1–32 characters; descriptions 1–100.
    const all = [command, ...(command.options ?? [])];
    for (const { name } of all) expect(name).toMatch(/^[-_a-z0-9]{1,32}$/);
    const descriptions = all.map(({ description }) => description);
    for (const description of descriptions) expect(description.length).toBeGreaterThan(0);
    for (const description of descriptions) expect(description.length).toBeLessThanOrEqual(100);
  });

  it('answers status with the version', () => {
    expect(answerCommand(interaction(COMMAND_NAME, 'status'))).toBe(
      `${BRANDING.displayName} ${SERVER_VERSION} is up and connected to Discord.`,
    );
  });

  it('has no answer for anything else', () => {
    expect(answerCommand(interaction(COMMAND_NAME, 'unknown'))).toBeNull();
    expect(answerCommand(interaction(COMMAND_NAME, null))).toBeNull();
    expect(answerCommand(interaction('other', 'status'))).toBeNull();
  });
});
