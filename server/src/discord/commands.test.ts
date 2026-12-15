import { BRANDING } from '@fireside/shared';
import { describe, expect, it } from 'vitest';
import { HardLimiter } from '../auth/login-limiter.js';
import { users } from '../db/schema.js';
import { testDatabase } from '../test-utils.js';
import { createUser, FIRST_USER_ID } from '../users/users.js';
import { SERVER_VERSION } from '../version.js';
import { LINK_RULE } from './bot.js';
import type { CommandInteraction, ModalSubmission } from './client.js';
import {
  answerCommand,
  answerForm,
  COMMAND_DEFINITIONS,
  COMMAND_NAME,
  LINK_FORM_FIELD,
  LINK_FORM_ID,
  linkCodeHint,
  type Answer,
  type CommandContext,
} from './commands.js';
import { createLinkCode, linkedUser } from './links.js';

const DISCORD_USER = '333333333333333333';
const OTHER_DISCORD_USER = '444444444444444444';
const NOW = new Date('2026-12-15T12:00:00.000Z');
const clock = () => NOW;

interface Named {
  name: string;
  description: string;
  options?: Named[];
}

function setup(publicUrl: string | null = null) {
  const { db } = testDatabase();
  const context: CommandContext = {
    db,
    publicUrl,
    linkLimiter: new HardLimiter(LINK_RULE, { now: clock }),
    now: clock,
  };
  return { db, context };
}

const command = (
  subcommand: string | null,
  options: Record<string, string> = {},
): CommandInteraction => ({
  id: '1',
  token: 't',
  guildId: '123456789012345678',
  userId: DISCORD_USER,
  command: COMMAND_NAME,
  subcommand,
  options,
});

const form = (code: string, userId = DISCORD_USER): ModalSubmission => ({
  id: '1',
  token: 't',
  guildId: '123456789012345678',
  userId,
  formId: LINK_FORM_ID,
  fields: { [LINK_FORM_FIELD]: code },
});

const text = (answer: Answer | null) => (answer?.kind === 'message' ? answer.content : null);

describe('command definitions', () => {
  it('have one command, named after the product, with valid names and descriptions', () => {
    expect(COMMAND_DEFINITIONS).toHaveLength(1);
    const root = COMMAND_DEFINITIONS[0] as Named;
    expect(root.name).toBe(BRANDING.shortName);
    const all: Named[] = [root];
    for (const sub of root.options ?? []) all.push(sub, ...(sub.options ?? []));
    // Discord's rules: lower case, 1–32 characters; descriptions 1–100.
    for (const { name, description } of all) {
      expect(name).toMatch(/^[-_a-z0-9]{1,32}$/);
      expect(description.length).toBeGreaterThan(0);
      expect(description.length).toBeLessThanOrEqual(100);
    }
    expect((root.options ?? []).map(({ name }) => name)).toEqual(['status', 'link', 'unlink']);
  });
});

describe('status', () => {
  it('says the server is up and that you are not linked', () => {
    const { context } = setup();
    expect(text(answerCommand(command('status'), context))).toBe(
      `${BRANDING.displayName} ${SERVER_VERSION} is up and connected to Discord.\nYou're not linked. Use \`/${COMMAND_NAME} link\` to link.`,
    );
  });

  it('names the user you are linked to', () => {
    const { context, db } = setup();
    const { code } = createLinkCode(db, FIRST_USER_ID, clock);
    answerCommand(command('link', { code }), context);
    expect(text(answerCommand(command('status'), context))).toMatch(
      /\nYou're linked to the user `admin`\.$/,
    );
  });
});

describe('link', () => {
  it('opens a form with the hint when no code is given', () => {
    const { context } = setup('https://dashboard.example.com');
    const answer = answerCommand(command('link'), context);
    expect(answer?.kind).toBe('form');
    const definition = answer?.kind === 'form' ? answer.form : undefined;
    expect(definition?.custom_id).toBe(LINK_FORM_ID);
    // Discord's limit for a form title.
    expect(definition?.title.length).toBeLessThanOrEqual(45);
    const json = JSON.stringify(definition);
    expect(json).toContain('https://dashboard.example.com/settings');
    expect(json).toContain(`"custom_id":"${LINK_FORM_FIELD}"`);
  });

  it('links with a code in the command or in the form', () => {
    const { context, db } = setup();
    const second = createUser(db, 'ola', { now: NOW });
    const first = createLinkCode(db, FIRST_USER_ID, clock).code;
    expect(text(answerCommand(command('link', { code: first }), context))).toBe(
      `Linked to the user \`admin\`. Unlink with \`/${COMMAND_NAME} unlink\`.`,
    );
    const other = createLinkCode(db, second, clock).code;
    expect(text(answerForm(form(other, OTHER_DISCORD_USER), context))).toBe(
      `Linked to the user \`ola\`. Unlink with \`/${COMMAND_NAME} unlink\`.`,
    );
    expect(linkedUser(db, OTHER_DISCORD_USER)?.username).toBe('ola');
  });

  it('explains a wrong code and where to find the right one', () => {
    const { context } = setup();
    expect(text(answerForm(form('ABCD-EFGH'), context))).toBe(
      `That code doesn't work: it's wrong, used, or more than 10 minutes old.\n${linkCodeHint(null)}`,
    );
  });

  it('stops trying codes after 5 wrong ones, also a right one, for that Discord user only', () => {
    const { context, db } = setup();
    for (let i = 0; i < 5; i += 1) answerForm(form('ABCD-EFGH'), context);
    const { code } = createLinkCode(db, FIRST_USER_ID, clock);
    expect(text(answerForm(form(code), context))).toMatch(/^Too many wrong codes\. Try again in /);
    expect(linkedUser(db, DISCORD_USER)).toBeUndefined();
    expect(text(answerForm(form(code, OTHER_DISCORD_USER), context))).toMatch(/^Linked/);
  });

  it('refuses a deactivated user', () => {
    const { context, db } = setup();
    const { code } = createLinkCode(db, FIRST_USER_ID, clock);
    db.update(users).set({ disabledAt: '2026-12-15T11:00:00.000Z' }).run();
    expect(text(answerForm(form(code), context))).toBe(
      'That user is already linked to another Discord account, or is deactivated.',
    );
  });

  it('asks to unlink first when this Discord user is linked', () => {
    const { context, db } = setup();
    const second = createUser(db, 'ola', { now: NOW });
    answerForm(form(createLinkCode(db, FIRST_USER_ID, clock).code), context);
    expect(text(answerForm(form(createLinkCode(db, second, clock).code), context))).toBe(
      `Your Discord account is already linked to the user \`admin\`. Use \`/${COMMAND_NAME} unlink\` first.`,
    );
  });
});

describe('unlink', () => {
  it('unlinks, and says when there is nothing to unlink', () => {
    const { context, db } = setup();
    answerForm(form(createLinkCode(db, FIRST_USER_ID, clock).code), context);
    expect(text(answerCommand(command('unlink'), context))).toBe('Unlinked from the user `admin`.');
    expect(text(answerCommand(command('unlink'), context))).toBe("You're not linked.");
  });
});

describe('unknown commands and forms', () => {
  it('have no answer', () => {
    const { context } = setup();
    expect(answerCommand(command('unknown'), context)).toBeNull();
    expect(answerCommand(command(null), context)).toBeNull();
    expect(answerCommand({ ...command('status'), command: 'other' }, context)).toBeNull();
    expect(answerForm({ ...form('x'), formId: 'other' }, context)).toBeNull();
  });
});
