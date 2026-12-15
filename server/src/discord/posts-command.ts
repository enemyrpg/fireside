import {
  BRANDING,
  DISCORD_OLD_DROP_HOURS,
  DISCORD_ROUTE_DETAILS,
  DISCORD_ROUTE_LABELS,
  type DiscordPostNames,
  type DiscordSharing,
} from '@fireside/shared';
import { systemClock, type Clock } from '../auth/api-keys.js';
import type { Db } from '../db/index.js';
import {
  ButtonStyle,
  ComponentType,
  type AutocompleteRequest,
  type ButtonPress,
  type CommandInteraction,
  type MessageComponents,
  type OptionChoice,
} from './client.js';
import { linkedUser } from './links.js';
import { accountPosts, setAccountPosts } from './posts/consent.js';
import { escapeMarkdown, formatGp } from './posts/message.js';

// `/fireside posts`: a user turns posts on or off for their own OSRS accounts
// from Discord, and sees what the server posts (docs/discord.md). The same
// choice as Settings → Profile → Discord. Answers are only shown to the person
// who asked, and only ever list their own accounts.

/** Every menu and button ID starts with this. */
export const POSTS_ID_PREFIX = `${BRANDING.shortName}:posts:`;
/** A menu stops working after this long. */
export const POSTS_MENU_MINUTES = 15;
/** The `account` option's value for every account. */
export const ALL_ACCOUNTS = 'all';
/** Discord shows at most 25 entries in a menu or a list of suggestions. */
const MAX_CHOICES = 25;

/** What a handler returns: a new private message, or a change to the menu that was used. */
export type PostsAnswer =
  | { kind: 'message'; content: string; components?: MessageComponents }
  | { kind: 'update'; content: string; components: MessageComponents };

interface PostsContext {
  db: Db;
  now?: Clock;
}

interface OwnAccount {
  accountId: number;
  name: string | null;
  enabled: boolean;
  /** The account's own weekly summary (only with `enabled`). */
  weekly: boolean;
}

const COMMAND = `/${BRANDING.shortName}`;
const NOT_LINKED = `You're not linked. Use \`${COMMAND} link\` to link your ${BRANDING.displayName} user first.`;
const DISABLED = 'Your user is deactivated. Ask the admin.';
const NO_ACCOUNTS = `You have no OSRS accounts in ${BRANDING.displayName} yet. They show up once the RuneLite plugin has sent something.`;
const EXPIRED = `This menu has expired. Use \`${COMMAND} posts\` again.`;

const accountLabel = (account: OwnAccount) =>
  account.name ?? `Account ${String(account.accountId)}`;
const onOff = (enabled: boolean) => (enabled ? 'on' : 'off');

function namesText(names: DiscordPostNames): string {
  switch (names) {
    case 'osrs':
      return 'your OSRS name';
    case 'discord':
      return 'your Discord name as a mention, which never pings';
    case 'both':
      return 'your OSRS name and your Discord name as a mention, which never pings';
  }
}

/**
 * What the server posts, as the admin chose it, in a few lines (the same as
 * "What is shared" in the dashboard).
 */
export function sharingText({
  routes,
  postNames,
  skipOldDrops,
  weeklyMinPlayers,
}: DiscordSharing): string {
  const lines = ['**What this server posts in Discord**, for accounts you turn on:'];
  if (routes.length === 0) {
    lines.push("Nothing right now: the admin hasn't turned on any posts.");
    return lines.join('\n');
  }
  for (const route of routes) {
    const what =
      route.type === 'valuable_drop'
        ? `one item worth at least ${formatGp(route.minValue ?? 0)}`
        : route.type === 'weekly_shared'
          ? `${DISCORD_ROUTE_DETAILS[route.type]}, when at least ${String(weeklyMinPlayers)} players took part`
          : DISCORD_ROUTE_DETAILS[route.type];
    lines.push(
      `- ${DISCORD_ROUTE_LABELS[route.type]}: ${what}, in #${escapeMarkdown(route.channelName)}`,
    );
  }
  lines.push(`Posts show ${namesText(postNames)}.`);
  lines.push(
    skipOldDrops
      ? `Events that reach the server more than ${String(DISCORD_OLD_DROP_HOURS)} hours late are not posted.`
      : 'Events that reach the server late are posted too, with the time they happened.',
  );
  return lines.join('\n');
}

/** Whether the admin posts accounts' own weekly summaries. */
const weeklyOffered = (sharing: DiscordSharing) =>
  sharing.routes.some((route) => route.type === 'weekly_account');

function statusLines(accounts: readonly OwnAccount[], weekly = false): string {
  return accounts
    .map(
      (account) =>
        `- ${escapeMarkdown(accountLabel(account))}: ${onOff(account.enabled)}${
          weekly && account.enabled ? `, weekly summary ${onOff(account.weekly)}` : ''
        }`,
    )
    .join('\n');
}

/** The linked, active user's own accounts, or the reason there are none to show. */
function ownAccounts(
  db: Db,
  discordUserId: string | null,
): { userId: number; accounts: OwnAccount[]; sharing: DiscordSharing } | { refusal: string } {
  const user = discordUserId === null ? undefined : linkedUser(db, discordUserId);
  if (!user) return { refusal: NOT_LINKED };
  if (user.disabled) return { refusal: DISABLED };
  const posts = accountPosts(db, user.id, true);
  return { userId: user.id, accounts: posts.accounts, sharing: posts.sharing };
}

const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

/** What the menu has chosen: one account (by ID), all of them, or nothing yet. */
type Selection = number | typeof ALL_ACCOUNTS | null;

/** The menu's entry for every account, offered when there are several. */
const ALL_OPTION = { label: 'All accounts', value: ALL_ACCOUNTS };

/** The accounts a selection stands for. */
function selectedAccounts(accounts: readonly OwnAccount[], selected: Selection): OwnAccount[] {
  if (selected === ALL_ACCOUNTS) return accounts.length > 1 ? [...accounts] : [];
  return accounts.filter((account) => account.accountId === selected);
}

/** The menu: what is shared, each account's status, a choice of account and two buttons. */
function menu(
  accounts: readonly OwnAccount[],
  shared: DiscordSharing,
  { issued, selected, note }: { issued: number; selected: Selection; note?: string },
): { content: string; components: MessageComponents } {
  const several = accounts.length > 1;
  const offered = weeklyOffered(shared);
  // "All accounts" takes one of the menu's 25 places.
  const shown = accounts.slice(0, several ? MAX_CHOICES - 1 : MAX_CHOICES);
  const chosen = selectedAccounts(shown, selected);
  const chosenId =
    selected === ALL_ACCOUNTS && chosen.length > 0
      ? ALL_ACCOUNTS
      : chosen[0] !== undefined
        ? String(chosen[0].accountId)
        : 'none';
  const content = [
    ...(note === undefined ? [] : [note, '']),
    sharingText(shared),
    '',
    '**Your accounts**',
    statusLines(accounts, offered),
    '',
    offered
      ? 'Choose an account, then turn posts, or its weekly summary, on or off.'
      : 'Choose an account, then turn posts on or off.',
  ].join('\n');
  const weeklyButton = (on: boolean): MessageComponents[number]['components'][number] => ({
    type: ComponentType.Button,
    style: on ? ButtonStyle.Success : ButtonStyle.Secondary,
    label: on ? 'Weekly summary on' : 'Weekly summary off',
    custom_id: `${POSTS_ID_PREFIX}weekly-${onOff(on)}:${chosenId}:${String(issued)}`,
    // The weekly summary needs posts on; only a change that does something.
    disabled: on
      ? !chosen.some((account) => account.enabled && !account.weekly)
      : !chosen.some((account) => account.weekly),
  });
  const button = (enabled: boolean): MessageComponents[number]['components'][number] => ({
    type: ComponentType.Button,
    style: enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
    label: enabled ? 'Turn on' : 'Turn off',
    custom_id: `${POSTS_ID_PREFIX}${onOff(enabled)}:${chosenId}:${String(issued)}`,
    // Only a change that does something can be pressed.
    disabled: chosen.every((account) => account.enabled === enabled),
  });
  return {
    content,
    components: [
      {
        type: ComponentType.ActionRow,
        components: [
          {
            type: ComponentType.StringSelect,
            custom_id: `${POSTS_ID_PREFIX}pick:${String(issued)}`,
            placeholder: 'Choose an account',
            options: [
              ...(several ? [{ ...ALL_OPTION, default: chosenId === ALL_ACCOUNTS }] : []),
              ...shown.map((account) => ({
                label: accountLabel(account).slice(0, 100),
                value: String(account.accountId),
                description: `Posts ${onOff(account.enabled)}`,
                default: String(account.accountId) === chosenId,
              })),
            ],
          },
        ],
      },
      { type: ComponentType.ActionRow, components: [button(true), button(false)] },
      ...(offered
        ? [
            {
              type: ComponentType.ActionRow as const,
              components: [weeklyButton(true), weeklyButton(false)],
            },
          ]
        : []),
    ],
  };
}

/** The account an `account` option names: by ID (a suggestion) or by name (typed). */
function findAccount(accounts: readonly OwnAccount[], value: string): OwnAccount | undefined {
  const trimmed = value.trim();
  return (
    accounts.find((account) => String(account.accountId) === trimmed) ??
    accounts.find((account) => account.name?.toLowerCase() === trimmed.toLowerCase())
  );
}

/** `/fireside posts`, with or without `account` and `enabled`. */
export function postsCommand(interaction: CommandInteraction, context: PostsContext): PostsAnswer {
  const now = (context.now ?? systemClock)();
  const own = ownAccounts(context.db, interaction.userId);
  if ('refusal' in own) return { kind: 'message', content: own.refusal };
  const { accounts } = own;
  if (accounts.length === 0) return { kind: 'message', content: NO_ACCOUNTS };

  const accountOption = interaction.options.account?.trim() ?? '';
  const enabledOption = interaction.options.enabled?.trim().toLowerCase() ?? '';
  if (accountOption === '' && enabledOption === '') {
    return {
      kind: 'message',
      ...menu(accounts, own.sharing, { issued: seconds(now), selected: null }),
    };
  }
  if (enabledOption !== '' && enabledOption !== 'on' && enabledOption !== 'off') {
    return { kind: 'message', content: 'Choose `on` or `off` for `enabled`.' };
  }

  let targets: OwnAccount[];
  // "all" when the suggestion was chosen, its name when it was typed.
  if ([ALL_ACCOUNTS, ALL_OPTION.label.toLowerCase()].includes(accountOption.toLowerCase())) {
    targets = accounts;
  } else if (accountOption !== '') {
    const found = findAccount(accounts, accountOption);
    if (!found) {
      return {
        kind: 'message',
        content: `None of your accounts is called "${escapeMarkdown(accountOption.slice(0, 100))}". Your accounts:\n${statusLines(accounts)}`,
      };
    }
    targets = [found];
  } else if (accounts.length === 1) {
    targets = accounts;
  } else {
    return {
      kind: 'message',
      content: `You have several accounts: choose one with \`account:\`, or "All accounts".\n${statusLines(accounts)}`,
    };
  }

  if (enabledOption === '') {
    // The menu, with that account (or every account) already chosen.
    const [first] = targets;
    const selected: Selection =
      targets.length > 1 ? ALL_ACCOUNTS : first !== undefined ? first.accountId : null;
    return { kind: 'message', ...menu(accounts, own.sharing, { issued: seconds(now), selected }) };
  }
  const enabled = enabledOption === 'on';
  for (const account of targets) {
    setAccountPosts(context.db, { userId: own.userId, accountId: account.accountId, enabled, now });
  }
  const names = targets.map((account) => escapeMarkdown(accountLabel(account))).join(', ');
  const after = enabled
    ? `\n\n${sharingText(own.sharing)}`
    : '\nPosts already in Discord stay there.';
  return { kind: 'message', content: `Posts turned ${onOff(enabled)} for ${names}.${after}` };
}

/**
 * A choice in the menu or a press on one of its buttons, or `null` for an ID
 * that isn't the menu's. Every press checks the user and the account again.
 */
export function postsMenuPress(press: ButtonPress, context: PostsContext): PostsAnswer | null {
  if (!press.buttonId.startsWith(POSTS_ID_PREFIX)) return null;
  const now = (context.now ?? systemClock)();
  const parts = press.buttonId.slice(POSTS_ID_PREFIX.length).split(':');
  const [action, ...rest] = parts;
  const issued = Number(rest[rest.length - 1]);
  if (!Number.isInteger(issued) || seconds(now) - issued > POSTS_MENU_MINUTES * 60) {
    return { kind: 'update', content: EXPIRED, components: [] };
  }
  const own = ownAccounts(context.db, press.userId);
  if ('refusal' in own) return { kind: 'update', content: own.refusal, components: [] };
  const { accounts } = own;
  if (accounts.length === 0) return { kind: 'update', content: NO_ACCOUNTS, components: [] };

  /** The selection a menu value or button ID names, checked against the user's own accounts. */
  const selectionOf = (value: string | undefined): Selection => {
    if (value === ALL_ACCOUNTS) return ALL_ACCOUNTS;
    return accounts.find((account) => String(account.accountId) === value)?.accountId ?? null;
  };
  if (action === 'pick') {
    return {
      kind: 'update',
      ...menu(accounts, own.sharing, { issued, selected: selectionOf(press.values[0]) }),
    };
  }
  const weekly = action === 'weekly-on' || action === 'weekly-off';
  if ((action !== 'on' && action !== 'off' && !weekly) || rest.length !== 2) return null;
  const selected = selectionOf(rest[0]);
  const targets = selectedAccounts(accounts, selected);
  if (targets.length === 0) {
    return {
      kind: 'update',
      ...menu(accounts, own.sharing, {
        issued,
        selected: null,
        note: 'Choose one of your accounts first.',
      }),
    };
  }
  if (weekly) {
    const on = action === 'weekly-on';
    // Only accounts with posts on can have a weekly summary.
    const changing = targets.filter((account) => !on || account.enabled);
    for (const account of changing) {
      setAccountPosts(context.db, {
        userId: own.userId,
        accountId: account.accountId,
        weekly: on,
        now,
      });
    }
    const after = ownAccounts(context.db, press.userId);
    const names = changing.map((account) => escapeMarkdown(accountLabel(account))).join(', ');
    return {
      kind: 'update',
      ...menu('refusal' in after ? accounts : after.accounts, own.sharing, {
        issued,
        selected,
        note:
          changing.length === 0
            ? 'Turn posts on for the account first.'
            : `Weekly summary turned ${onOff(on)} for ${names}.`,
      }),
    };
  }
  const enabled = action === 'on';
  for (const account of targets) {
    setAccountPosts(context.db, { userId: own.userId, accountId: account.accountId, enabled, now });
  }
  const changed = new Set(targets.map((account) => account.accountId));
  const updated = accounts.map((candidate) =>
    changed.has(candidate.accountId)
      ? { ...candidate, enabled, weekly: enabled && candidate.weekly }
      : candidate,
  );
  const names = targets.map((account) => escapeMarkdown(accountLabel(account))).join(', ');
  return {
    kind: 'update',
    ...menu(updated, own.sharing, {
      issued,
      selected,
      note: `Posts turned ${onOff(enabled)} for ${names}.`,
    }),
  };
}

/** Suggestions while someone types `account:`: only their own accounts. */
export function postsSuggestions(
  request: AutocompleteRequest,
  context: PostsContext,
): OptionChoice[] {
  if (request.focused !== 'account') return [];
  const own = ownAccounts(context.db, request.userId);
  if ('refusal' in own) return [];
  const typed = (request.options.account ?? '').trim().toLowerCase();
  const matches = own.accounts
    .filter((account) => accountLabel(account).toLowerCase().includes(typed))
    .map((account) => ({
      name: `${accountLabel(account)} (posts ${onOff(account.enabled)})`.slice(0, 100),
      value: String(account.accountId),
    }));
  const all =
    own.accounts.length > 1 && 'all accounts'.includes(typed)
      ? [{ name: 'All accounts', value: ALL_ACCOUNTS }]
      : [];
  return [...all, ...matches].slice(0, MAX_CHOICES);
}
