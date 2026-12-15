import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { accountIds, accounts, auditLog, discordLinks, users } from '../db/schema.js';
import { testDatabase } from '../test-utils.js';
import { createUser, FIRST_USER_ID } from '../users/users.js';
import {
  HIDE_BUTTON_ID,
  type AutocompleteRequest,
  type ButtonPress,
  type CommandInteraction,
} from './client.js';
import { COMMAND_NAME } from './commands.js';
import {
  ALL_ACCOUNTS,
  POSTS_ID_PREFIX,
  POSTS_MENU_MINUTES,
  postsCommand,
  postsMenuPress,
  postsSuggestions,
  sharingText,
  type PostsAnswer,
} from './posts-command.js';
import { accountPosts } from './posts/consent.js';
import { createRoute } from './posts/routes.js';
import { updateDiscordSettings } from './settings.js';

const DISCORD_USER = '333333333333333333';
const NOW = new Date('2026-12-15T12:00:00.000Z');
const ISSUED = Math.floor(NOW.getTime() / 1000);
const admin = { actorUserId: FIRST_USER_ID, now: NOW };

function setup({ link = true, names = ['Zezima', 'Iron_Btw'] } = {}) {
  const { db } = testDatabase();
  if (link) {
    db.insert(discordLinks)
      .values({ userId: FIRST_USER_ID, discordUserId: DISCORD_USER, linkedAt: NOW.toISOString() })
      .run();
  }
  const ids = names.map((name, index) =>
    addAccount(db, FIRST_USER_ID, `hash-${String(index)}`, name),
  );
  // Someone else's account: never shown, never changed.
  const other = createUser(db, 'ola', { now: NOW });
  const otherAccount = addAccount(db, other, 'other', 'Ola');
  const context = { db, now: () => NOW };
  const own = () => accountPosts(db, FIRST_USER_ID, true).accounts;
  return { db, context, ids, otherAccount, own };
}

function addAccount(
  db: ReturnType<typeof testDatabase>['db'],
  userId: number,
  hash: string,
  name: string | null,
): number {
  const id = db
    .insert(accountIds)
    .values({ userId, accountHash: hash })
    .returning({ id: accountIds.id })
    .get().id;
  db.insert(accounts)
    .values({
      id,
      userId,
      accountHash: hash,
      displayName: name,
      firstSeenAt: NOW.toISOString(),
      lastSeenAt: NOW.toISOString(),
    })
    .run();
  return id;
}

const base = {
  id: '1',
  token: 't',
  guildId: '123456789012345678',
  userId: DISCORD_USER,
  memberRoleIds: [],
  names: null,
};

const command = (options: Record<string, string> = {}): CommandInteraction => ({
  ...base,
  command: COMMAND_NAME,
  subcommand: 'posts',
  options,
});

const press = (buttonId: string, values: string[] = []): ButtonPress => ({
  ...base,
  buttonId,
  values,
});

/** The custom IDs in an answer's menu and buttons, with whether each can be used. */
function controls(answer: PostsAnswer | null) {
  return (answer?.components ?? []).flatMap((row) =>
    row.components.map((component) => ({
      id: 'custom_id' in component ? component.custom_id : null,
      disabled: 'disabled' in component ? (component.disabled ?? false) : false,
      options:
        'options' in component
          ? component.options.map((option) => ({
              label: option.label,
              value: option.value,
              default: option.default ?? false,
            }))
          : undefined,
    })),
  );
}

describe(`/${COMMAND_NAME} posts`, () => {
  it('shows what is shared, your accounts and a menu; buttons wait for a choice', () => {
    const { db, context, ids } = setup();
    createRoute(
      db,
      {
        channelId: '10000000000000010',
        channelName: 'drops',
        type: 'valuable_drop',
        minValue: 1_000_000,
        enabled: true,
      },
      admin,
    );
    const answer = postsCommand(command(), context);
    expect(answer.kind).toBe('message');
    expect(answer.content).toContain('- Valuable drops: one item worth at least 1M, in #drops');
    expect(answer.content).toContain('Posts show your OSRS name.');
    expect(answer.content).toContain('- Zezima: off\n- Iron\\_Btw: off');
    // No channel IDs in what users see.
    expect(answer.content).not.toContain('10000000000000010');
    expect(controls(answer)).toEqual([
      {
        id: `${POSTS_ID_PREFIX}pick:${String(ISSUED)}`,
        disabled: false,
        options: [
          { label: 'All accounts', value: ALL_ACCOUNTS, default: false },
          { label: 'Zezima', value: String(ids[0]), default: false },
          { label: 'Iron_Btw', value: String(ids[1]), default: false },
        ],
      },
      { id: `${POSTS_ID_PREFIX}on:none:${String(ISSUED)}`, disabled: true, options: undefined },
      { id: `${POSTS_ID_PREFIX}off:none:${String(ISSUED)}`, disabled: true, options: undefined },
    ]);
  });

  it('turns posts on from the menu, for your own account only, and audits it', () => {
    const { db, context, ids, otherAccount, own } = setup();
    const [zezima] = ids;
    const picked = postsMenuPress(
      press(`${POSTS_ID_PREFIX}pick:${String(ISSUED)}`, [String(zezima)]),
      context,
    );
    expect(picked?.kind).toBe('update');
    const buttons = controls(picked).slice(1);
    expect(buttons).toEqual([
      {
        id: `${POSTS_ID_PREFIX}on:${String(zezima)}:${String(ISSUED)}`,
        disabled: false,
        options: undefined,
      },
      {
        id: `${POSTS_ID_PREFIX}off:${String(zezima)}:${String(ISSUED)}`,
        disabled: true,
        options: undefined,
      },
    ]);

    const on = postsMenuPress(press(buttons[0]?.id ?? ''), context);
    expect(on?.content).toMatch(/^Posts turned on for Zezima\./);
    expect(on?.content).toContain('- Zezima: on');
    expect(own().map((account) => account.enabled)).toEqual([true, false]);
    expect(
      db.select({ action: auditLog.action, target: auditLog.target }).from(auditLog).all(),
    ).toContainEqual({ action: 'discord.posts.update', target: `account:${String(zezima)}` });

    // A made-up button for someone else's account changes nothing.
    const forged = postsMenuPress(
      press(`${POSTS_ID_PREFIX}on:${String(otherAccount)}:${String(ISSUED)}`),
      context,
    );
    expect(forged?.content).toMatch(/^Choose one of your accounts first\./);
    expect(accountPosts(db, 2, true).accounts.map((account) => account.enabled)).toEqual([false]);
  });

  it('turns an account’s own weekly summary on and off, only with posts on', () => {
    const { db, context, ids, own } = setup();
    const [zezima, iron] = ids;
    createRoute(
      db,
      {
        channelId: '10000000000000012',
        channelName: 'weekly',
        type: 'weekly_account',
        minValue: null,
        enabled: true,
      },
      admin,
    );
    const pick = (id: number | undefined) =>
      postsMenuPress(press(`${POSTS_ID_PREFIX}pick:${String(ISSUED)}`, [String(id)]), context);
    // Posts are off: the weekly summary can't be turned on.
    expect(controls(pick(zezima)).slice(3)).toEqual([
      {
        id: `${POSTS_ID_PREFIX}weekly-on:${String(zezima)}:${String(ISSUED)}`,
        disabled: true,
        options: undefined,
      },
      {
        id: `${POSTS_ID_PREFIX}weekly-off:${String(zezima)}:${String(ISSUED)}`,
        disabled: true,
        options: undefined,
      },
    ]);
    const refused = postsMenuPress(
      press(`${POSTS_ID_PREFIX}weekly-on:${String(zezima)}:${String(ISSUED)}`),
      context,
    );
    expect(refused?.content).toMatch(/^Turn posts on for the account first\./);
    postsMenuPress(press(`${POSTS_ID_PREFIX}on:${String(zezima)}:${String(ISSUED)}`), context);
    const on = postsMenuPress(
      press(`${POSTS_ID_PREFIX}weekly-on:${String(zezima)}:${String(ISSUED)}`),
      context,
    );
    expect(on?.content).toMatch(/^Weekly summary turned on for Zezima\./);
    expect(on?.content).toContain('- Zezima: on, weekly summary on\n- Iron\\_Btw: off');
    expect(own().map((account) => account.weekly)).toEqual([true, false]);
    expect(
      controls(on)
        .slice(3)
        .map((control) => control.disabled),
    ).toEqual([true, false]);
    // All accounts: only those with posts on change.
    const all = postsMenuPress(
      press(`${POSTS_ID_PREFIX}weekly-off:${ALL_ACCOUNTS}:${String(ISSUED)}`),
      context,
    );
    expect(all?.content).toMatch(/^Weekly summary turned off for Zezima, Iron\\_Btw\./);
    expect(own().map((account) => account.weekly)).toEqual([false, false]);
    expect(iron).toBeDefined();
  });

  it(`stops working after ${String(POSTS_MENU_MINUTES)} minutes, and for users who are no longer linked`, () => {
    const { db, context, ids } = setup();
    const old = String(ISSUED - POSTS_MENU_MINUTES * 60 - 1);
    expect(postsMenuPress(press(`${POSTS_ID_PREFIX}on:${String(ids[0])}:${old}`), context)).toEqual(
      {
        kind: 'update',
        content: `This menu has expired. Use \`/${COMMAND_NAME} posts\` again.`,
        components: [],
      },
    );
    db.delete(discordLinks).run();
    const unlinked = postsMenuPress(
      press(`${POSTS_ID_PREFIX}on:${String(ids[0])}:${String(ISSUED)}`),
      context,
    );
    expect(unlinked?.content).toMatch(/^You're not linked\./);
    expect(postsMenuPress(press(HIDE_BUTTON_ID), context)).toBeNull();
  });

  it('turns posts on and off with the quick form, by name, ID or for all accounts', () => {
    const { context, ids, own } = setup();
    expect(postsCommand(command({ account: 'zezima', enabled: 'on' }), context).content).toMatch(
      /^Posts turned on for Zezima\.\n\n\*\*What this server posts/,
    );
    expect(own().map((account) => account.enabled)).toEqual([true, false]);
    expect(postsCommand(command({ account: ALL_ACCOUNTS, enabled: 'off' }), context).content).toBe(
      'Posts turned off for Zezima, Iron\\_Btw.\nPosts already in Discord stay there.',
    );
    expect(own().map((account) => account.enabled)).toEqual([false, false]);
    // Without `enabled`: the menu, with that account already chosen.
    const iron = postsCommand(command({ account: String(ids[1]) }), context);
    expect(controls(iron)[0]?.options?.find((option) => option.default)?.label).toBe('Iron_Btw');
    expect(
      controls(iron)
        .slice(1)
        .map(({ id, disabled }) => ({ id, disabled })),
    ).toEqual([
      { id: `${POSTS_ID_PREFIX}on:${String(ids[1])}:${String(ISSUED)}`, disabled: false },
      { id: `${POSTS_ID_PREFIX}off:${String(ids[1])}:${String(ISSUED)}`, disabled: true },
    ]);
    expect(postsCommand(command({ enabled: 'on' }), context).content).toMatch(
      /^You have several accounts: choose one with `account:`/,
    );
    expect(postsCommand(command({ account: 'Ola', enabled: 'on' }), context).content).toMatch(
      /^None of your accounts is called "Ola"\./,
    );
    expect(postsCommand(command({ account: 'zezima', enabled: 'maybe' }), context).content).toBe(
      'Choose `on` or `off` for `enabled`.',
    );
  });

  it('chooses All accounts in the menu, and turns them all on or off from there', () => {
    const { context, own } = setup();
    const menu = postsCommand(command({ account: ALL_ACCOUNTS }), context);
    // Typed instead of chosen from the suggestions: the same.
    expect(postsCommand(command({ account: 'all accounts' }), context)).toEqual(menu);
    expect(controls(menu)[0]?.options?.find((option) => option.default)?.label).toBe(
      'All accounts',
    );
    const [on, off] = controls(menu).slice(1);
    // Both are off: only Turn on does something.
    expect([on?.disabled, off?.disabled]).toEqual([false, true]);
    const after = postsMenuPress(press(on?.id ?? ''), context);
    expect(after?.content).toMatch(/^Posts turned on for Zezima, Iron\\_Btw\./);
    expect(own().map((account) => account.enabled)).toEqual([true, true]);
    expect(
      controls(after)
        .slice(1)
        .map(({ disabled }) => disabled),
    ).toEqual([true, false]);
    // One on, one off: both buttons do something.
    postsCommand(command({ account: 'zezima', enabled: 'off' }), context);
    const mixed = postsMenuPress(
      press(`${POSTS_ID_PREFIX}pick:${String(ISSUED)}`, [ALL_ACCOUNTS]),
      context,
    );
    expect(
      controls(mixed)
        .slice(1)
        .map(({ disabled }) => disabled),
    ).toEqual([false, false]);
  });

  it('needs no account with only one, and refuses users who are not linked or deactivated', () => {
    const one = setup({ names: ['Zezima'] });
    expect(postsCommand(command({ enabled: 'on' }), one.context).content).toMatch(
      /^Posts turned on for Zezima\./,
    );
    expect(postsCommand(command(), setup({ link: false }).context).content).toMatch(
      /^You're not linked\./,
    );
    expect(postsCommand(command(), setup({ names: [] }).context).content).toMatch(
      /^You have no OSRS accounts/,
    );
    one.db
      .update(users)
      .set({ disabledAt: NOW.toISOString() })
      .where(eq(users.id, FIRST_USER_ID))
      .run();
    expect(postsCommand(command(), one.context).content).toBe(
      'Your user is deactivated. Ask the admin.',
    );
  });

  it('suggests only your own accounts, and All accounts when you have several', () => {
    const { context, ids } = setup();
    const request = (typed: string): AutocompleteRequest => ({
      ...command({ account: typed }),
      focused: 'account',
    });
    expect(postsSuggestions(request(''), context)).toEqual([
      { name: 'All accounts', value: ALL_ACCOUNTS },
      { name: 'Zezima (posts off)', value: String(ids[0]) },
      { name: 'Iron_Btw (posts off)', value: String(ids[1]) },
    ]);
    expect(postsSuggestions(request('iron'), context)).toEqual([
      { name: 'Iron_Btw (posts off)', value: String(ids[1]) },
    ]);
    expect(postsSuggestions(request('ola'), context)).toEqual([]);
    expect(postsSuggestions(request(''), setup({ link: false }).context)).toEqual([]);
  });

  it('describes every choice the admin can make', () => {
    const { db } = setup();
    const shared = () => accountPosts(db, FIRST_USER_ID, true).sharing;
    expect(sharingText(shared())).toBe(
      "**What this server posts in Discord**, for accounts you turn on:\nNothing right now: the admin hasn't turned on any posts.",
    );
    createRoute(
      db,
      {
        channelId: '10000000000000010',
        channelName: 'big_drops',
        type: 'valuable_drop',
        minValue: 50_000_000,
        enabled: true,
      },
      admin,
    );
    createRoute(
      db,
      {
        channelId: '10000000000000011',
        channelName: 'pets',
        type: 'pet',
        minValue: null,
        enabled: true,
      },
      admin,
    );
    updateDiscordSettings(db, { postNames: 'both', skipOldDrops: false }, admin);
    expect(sharingText(shared())).toBe(
      [
        '**What this server posts in Discord**, for accounts you turn on:',
        '- Valuable drops: one item worth at least 50M, in #big\\_drops',
        '- Pets: a new pet (not a duplicate), in #pets',
        'Posts show your OSRS name and your Discord name as a mention, which never pings.',
        'Events that reach the server late are posted too, with the time they happened.',
      ].join('\n'),
    );
    updateDiscordSettings(db, { skipOldDrops: true }, admin);
    expect(sharingText(shared())).toContain(
      'Events that reach the server more than 6 hours late are not posted.',
    );
    createRoute(
      db,
      {
        channelId: '10000000000000012',
        channelName: 'weekly',
        type: 'weekly_shared',
        minValue: null,
        enabled: true,
      },
      admin,
    );
    updateDiscordSettings(db, { weeklyMinPlayers: 4 }, admin);
    expect(sharingText(shared())).toContain(
      "- Weekly summary (shared): last week's total for everyone with posts on, on Mondays, without names, when at least 4 players took part, in #weekly",
    );
  });
});
