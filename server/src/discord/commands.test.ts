import { BRANDING } from '@fireside/shared';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createApiKey, ownKey } from '../auth/api-keys.js';
import { HardLimiter } from '../auth/login-limiter.js';
import { apiKeys, invites, users } from '../db/schema.js';
import { testDatabase } from '../test-utils.js';
import { createUser, FIRST_USER_ID } from '../users/users.js';
import { SERVER_VERSION } from '../version.js';
import { API_KEYS_PER_HOUR, JOIN_LINKS_PER_HOUR, LINK_RULE, RESET_LINKS_PER_HOUR } from './bot.js';
import type { CommandInteraction, ModalSubmission } from './client.js';
import {
  answerCommand,
  answerForm,
  COMMAND_DEFINITIONS,
  COMMAND_NAME,
  KEY_FORM_FIELD,
  KEY_FORM_ID,
  LINK_FORM_FIELD,
  LINK_FORM_ID,
  linkCodeHint,
  type Answer,
  type CommandContext,
} from './commands.js';
import { createLinkCode, linkedUser, linkStatus } from './links.js';
import { updateDiscordSettings } from './settings.js';
import { WindowLimiter } from './window-limiter.js';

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
    joinLimiter: new WindowLimiter(JOIN_LINKS_PER_HOUR, 60 * 60 * 1000, clock),
    resetLimiter: new WindowLimiter(RESET_LINKS_PER_HOUR, 60 * 60 * 1000, clock),
    keyLimiter: new WindowLimiter(API_KEYS_PER_HOUR, 60 * 60 * 1000, clock),
    maxUsers: null,
    now: clock,
  };
  return { db, context };
}

const NAMES = { username: 'ola.nordmann', displayName: 'Ola' };

const command = (
  subcommand: string | null,
  options: Record<string, string> = {},
): CommandInteraction => ({
  id: '1',
  token: 't',
  guildId: '123456789012345678',
  userId: DISCORD_USER,
  memberRoleIds: [],
  names: NAMES,
  command: COMMAND_NAME,
  subcommand,
  options,
});

const form = (code: string, userId = DISCORD_USER): ModalSubmission => ({
  id: '1',
  token: 't',
  guildId: '123456789012345678',
  userId,
  memberRoleIds: [],
  names: NAMES,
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
    expect((root.options ?? []).map(({ name }) => name)).toEqual([
      'status',
      'link',
      'join',
      'reset-password',
      'api-key',
      'posts',
      'unlink',
    ]);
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

  it('keeps the Discord names with the link, and updates them with every command', () => {
    const { context, db } = setup();
    const code = createLinkCode(db, FIRST_USER_ID, clock).code;
    answerCommand(command('link', { code }), context);
    expect(linkStatus(db, FIRST_USER_ID, clock).account).toEqual(NAMES);

    const renamed = { username: 'ola.nordmann', displayName: 'Ola N' };
    answerCommand({ ...command('status'), names: renamed }, context);
    expect(linkStatus(db, FIRST_USER_ID, clock).account).toEqual(renamed);
    // Without names (Discord didn't send them), the old ones stay.
    answerCommand({ ...command('status'), names: null }, context);
    expect(linkStatus(db, FIRST_USER_ID, clock).account).toEqual(renamed);
    // Another Discord user's command changes nothing here.
    answerCommand(
      {
        ...command('status'),
        userId: OTHER_DISCORD_USER,
        names: { username: 'x', displayName: null },
      },
      context,
    );
    expect(linkStatus(db, FIRST_USER_ID, clock).account).toEqual(renamed);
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

describe('join', () => {
  const ROLE = '10000000000000001';
  const PUBLIC = 'https://dashboard.example.com';

  /** Login mode (a password set), a public address, and `ROLE` chosen. */
  function joinable() {
    const setUp = setup(PUBLIC);
    setUp.db.update(users).set({ passwordHash: '$argon2id$x' }).run();
    updateDiscordSettings(setUp.db, { joinRoleIds: [ROLE] }, { actorUserId: 1, now: NOW });
    return setUp;
  }
  const join = (memberRoleIds: string[] = [ROLE]) => ({ ...command('join'), memberRoleIds });

  it('is off without a public address or in local mode', () => {
    const local = setup(PUBLIC);
    expect(text(answerCommand(join(), local.context))).toMatch(
      /^Joining through Discord isn't turned on/,
    );
    const { context, db } = setup(null);
    db.update(users).set({ passwordHash: '$argon2id$x' }).run();
    expect(text(answerCommand(join(), context))).toMatch(
      /^Joining through Discord isn't turned on/,
    );
  });

  it('needs a chosen role, unless everyone may join', () => {
    const { context, db } = setup(PUBLIC);
    db.update(users).set({ passwordHash: '$argon2id$x' }).run();
    expect(text(answerCommand(join(), context))).toMatch(/hasn't chosen who can join/);
    updateDiscordSettings(db, { joinRoleIds: [ROLE] }, { actorUserId: 1, now: NOW });
    expect(text(answerCommand(join(['20000000000000002']), context))).toBe(
      "You don't have a role that can join. Ask the admin.",
    );
    updateDiscordSettings(db, { joinMode: 'everyone' }, { actorUserId: 1, now: NOW });
    expect(text(answerCommand(join([]), context))).toMatch(/^Here's your invite link/);
  });

  it('gives a link for the asker only, a member invite made through Discord', () => {
    const { context, db } = joinable();
    const reply = answerCommand(join(), context);
    // Like a reset link: deleted from Discord after a few minutes.
    expect(reply).toMatchObject({ kind: 'message', secret: true });
    const answer = text(reply) ?? '';
    expect(answer).toMatch(/^Here's your invite link\./);
    expect(answer).toContain('This message disappears in 5 minutes');
    expect(answer).toMatch(/\nhttps:\/\/dashboard\.example\.com\/invite#[\w-]{20,}\n/);
    // Discord shows the time in each reader's own time zone.
    expect(answer).toContain(`<t:${String(NOW.getTime() / 1000 + 86_400)}:f>`);
    const [row] = db.select().from(invites).all();
    expect(row).toMatchObject({
      via: 'discord',
      discordUserId: DISCORD_USER,
      discordUsername: NAMES.username,
      discordDisplayName: NAMES.displayName,
      role: 'member',
      createdBy: null,
      label: null,
      canCreateApiKeys: true,
    });
  });

  it('replaces the earlier link, and stops after 3 links an hour', () => {
    const { context, db } = joinable();
    answerCommand(join(), context);
    expect(text(answerCommand(join(), context))).toMatch(
      /The link you got before no longer works\.\n/,
    );
    answerCommand(join(), context);
    expect(text(answerCommand(join(), context))).toBe(
      "You've asked for several links in the last hour. Try again in 60 minutes.",
    );
    const rows = db.select().from(invites).all();
    expect(rows.filter((row) => row.revokedAt === null)).toHaveLength(1);
    expect(rows.filter((row) => row.discordUserId !== null)).toHaveLength(1);
  });

  it('sends a linked Discord user to their own user', () => {
    const { context, db } = joinable();
    answerForm(form(createLinkCode(db, FIRST_USER_ID, clock).code), context);
    expect(text(answerCommand(join(), context))).toBe(
      `You already have a user: \`admin\`. Log in at ${PUBLIC}. Forgot your password? Use \`/${COMMAND_NAME} reset-password\`.`,
    );
  });

  it('says when the server is full', () => {
    const { context } = joinable();
    expect(text(answerCommand(join(), { ...context, maxUsers: 1 }))).toBe(
      'This server has no room for more users. Ask the admin.',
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

describe('reset-password', () => {
  const PUBLIC = 'https://dashboard.example.com';

  /** Login mode, a public address, and ola (a member) linked to `DISCORD_USER`. */
  function linked() {
    const setUp = setup(PUBLIC);
    const { db } = setUp;
    db.update(users).set({ passwordHash: '$argon2id$x' }).run();
    const ola = createUser(db, 'ola', { now: NOW });
    answerForm(form(createLinkCode(db, ola, clock).code), setUp.context);
    return { ...setUp, ola };
  }
  const resets = (db: ReturnType<typeof setup>['db']) =>
    db
      .select()
      .from(invites)
      .all()
      .filter((row) => row.type === 'password_reset');

  it('is off without a public address or in local mode, and needs a link', () => {
    expect(text(answerCommand(command('reset-password'), setup(PUBLIC).context))).toMatch(
      /^Password reset links through Discord aren't turned on/,
    );
    const { context, db } = setup(PUBLIC);
    db.update(users).set({ passwordHash: '$argon2id$x' }).run();
    expect(text(answerCommand(command('reset-password'), context))).toMatch(/^You're not linked\./);
  });

  it('gives a link for your own user, for an hour, made by you through Discord', () => {
    const { context, db, ola } = linked();
    const reply = answerCommand(command('reset-password'), context);
    expect(reply).toMatchObject({ kind: 'message', secret: true });
    const answer = text(reply) ?? '';
    expect(answer).toMatch(/^Here's a link to choose a new password for `ola`\./);
    expect(answer).toMatch(
      /\nThis message disappears in 5 minutes, or when you press "I've copied it"\.$/,
    );
    expect(answer).toMatch(/\nhttps:\/\/dashboard\.example\.com\/reset-password#[\w-]{20,}\n/);
    expect(answer).toContain(`<t:${String(NOW.getTime() / 1000 + 3600)}:f>`);
    expect(answer).not.toContain('authenticator');
    expect(resets(db)).toEqual([
      expect.objectContaining({
        targetUserId: ola,
        createdBy: ola,
        via: 'discord',
        expiresAt: new Date(NOW.getTime() + 60 * 60 * 1000).toISOString(),
      }),
    ]);
  });

  it('replaces the earlier link, and stops after 3 links an hour', () => {
    const { context, db } = linked();
    answerCommand(command('reset-password'), context);
    expect(text(answerCommand(command('reset-password'), context))).toMatch(
      /The link you got before no longer works\.\n/,
    );
    answerCommand(command('reset-password'), context);
    expect(text(answerCommand(command('reset-password'), context))).toMatch(
      /^You've asked for several links in the last hour\. Try again in 60 minutes\./,
    );
    expect(resets(db).filter((row) => row.revokedAt === null)).toHaveLength(1);
  });

  it('says a code is needed with two-factor on, and refuses an admin without it', () => {
    const { context, db, ola } = linked();
    db.update(users).set({ totpEnabledAt: NOW.toISOString() }).where(eq(users.id, ola)).run();
    expect(text(answerCommand(command('reset-password'), context))).toContain(
      'You also need a code from your authenticator app.',
    );
    db.update(users).set({ role: 'admin', totpEnabledAt: null }).where(eq(users.id, ola)).run();
    expect(text(answerCommand(command('reset-password'), context))).toMatch(
      /^Admins only get a reset link here with two-factor authentication on\./,
    );
  });

  it('refuses a deactivated user', () => {
    const { context, db, ola } = linked();
    db.update(users).set({ disabledAt: NOW.toISOString() }).where(eq(users.id, ola)).run();
    expect(text(answerCommand(command('reset-password'), context))).toBe(
      'Your user is deactivated. Ask the admin.',
    );
    expect(resets(db)).toEqual([]);
  });
});

describe('api-key', () => {
  /** Login mode, ola linked to `DISCORD_USER`, and the command on. */
  function allowed() {
    const setUp = setup();
    const { db } = setUp;
    db.update(users).set({ passwordHash: '$argon2id$x' }).run();
    const ola = createUser(db, 'ola', { now: NOW });
    answerForm(form(createLinkCode(db, ola, clock).code), setUp.context);
    updateDiscordSettings(db, { apiKeyCommand: true }, { actorUserId: 1, now: NOW });
    return { ...setUp, ola };
  }
  const keyForm = (name: string): ModalSubmission => ({
    ...form(''),
    formId: KEY_FORM_ID,
    fields: { [KEY_FORM_FIELD]: name },
  });
  const keysOf = (db: ReturnType<typeof setup>['db'], userId: number) =>
    db.select().from(apiKeys).where(eq(apiKeys.userId, userId)).all();

  it('is off until the admin turns it on', () => {
    const { context, db } = allowed();
    updateDiscordSettings(db, { apiKeyCommand: false }, { actorUserId: 1, now: NOW });
    expect(text(answerCommand(command('api-key'), context))).toMatch(
      /^The admin hasn't turned on API keys through Discord\./,
    );
    // A form opened before still checks.
    expect(text(answerForm(keyForm('Main PC'), context))).toMatch(/^The admin hasn't turned on/);
  });

  it('asks for a name, then shows the key once, for your own user', () => {
    const { context, db, ola } = allowed();
    const opened = answerCommand(command('api-key'), context);
    if (opened?.kind !== 'form') throw new Error('Expected a form');
    expect(opened.form.custom_id).toBe(KEY_FORM_ID);
    expect(JSON.stringify(opened.form)).toContain('"value":"Discord 2026-12-15"');

    const reply = answerForm(keyForm('  Main PC '), context);
    expect(reply).toMatchObject({ kind: 'message', secret: true });
    const answer = text(reply) ?? '';
    expect(answer).toMatch(/^Here's your API key "Main PC"\./);
    expect(answer).toMatch(
      /\nThis message disappears in 5 minutes, or when you press "I've copied it"\.$/,
    );
    const [key] = keysOf(db, ola);
    expect(key).toMatchObject({ name: 'Main PC', createdByUserId: ola, revokedAt: null });
    const shown = new RegExp(`\\n\`\`\`\\n(${BRANDING.apiKeyPrefix}\\w+)\\n\`\`\`\\n`).exec(
      answer,
    )?.[1];
    expect(shown?.startsWith(key?.prefix ?? 'x')).toBe(true);
  });

  it('follows the key permission, the name rules and the key limit', () => {
    const { context, db, ola } = allowed();
    expect(text(answerForm(keyForm('   '), context))).toMatch(/^Give the key a name/);
    expect(text(answerForm(keyForm('x'.repeat(101)), context))).toMatch(/^Name is too long/);
    for (let index = 0; index < 10; index += 1) {
      createApiKey(db, ownKey(ola), `Key ${String(index)}`, NOW);
    }
    expect(text(answerForm(keyForm('One more'), context))).toMatch(
      /^You already have 10 active API keys\./,
    );
    db.update(users).set({ canCreateApiKeys: false }).where(eq(users.id, ola)).run();
    expect(text(answerCommand(command('api-key'), context))).toBe(
      "Your user isn't allowed to create API keys. Ask the admin.",
    );
  });

  it('stops after 3 keys an hour, and refuses unlinked and deactivated users', () => {
    const { context, db, ola } = allowed();
    for (let index = 0; index < 3; index += 1) {
      expect(text(answerForm(keyForm(`PC ${String(index)}`), context))).toMatch(/^Here's your/);
    }
    expect(text(answerCommand(command('api-key'), context))).toMatch(
      /^You've asked for several keys in the last hour\./,
    );
    expect(text(answerForm(keyForm('PC 4'), context))).toMatch(/^You've asked for several keys/);
    expect(keysOf(db, ola)).toHaveLength(3);

    const other = { ...command('api-key'), userId: OTHER_DISCORD_USER };
    expect(text(answerCommand(other, context))).toMatch(/^You're not linked\./);
    db.update(users).set({ disabledAt: NOW.toISOString() }).where(eq(users.id, ola)).run();
    expect(text(answerCommand(command('api-key'), context))).toBe(
      'Your user is deactivated. Ask the admin.',
    );
  });
});
