import { BRANDING, type DiscordPostNames, type DiscordSharing } from '@fireside/shared';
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
export function sharingText({ routes, postNames, skipOldDrops }: DiscordSharing): string {
  const lines = ['**What this server posts in Discord**, for accounts you turn on:'];
  if (routes.length === 0) {
    lines.push("Nothing right now: the admin hasn't turned on any posts.");
    return lines.join('\n');
  }
  for (const route of routes) {
    // `valuable_drop` is the only type so far.
    lines.push(
      `- Valuable drops: one item worth at least ${formatGp(route.minValue)}, in #${escapeMarkdown(route.channelName)}`,
    );
  }
  lines.push(`Posts show ${namesText(postNames)}.`);
  lines.push(
    skipOldDrops
      ? 'Drops that reach the server more than 6 hours late are not posted.'
      : 'Drops that reach the server late are posted too, with the time they happened.',
  );
  return lines.join('\n');
}

function statusLines(accounts: readonly OwnAccount[]): string {
  return accounts
    .map((account) => `- ${escapeMarkdown(accountLabel(account))}: ${onOff(account.enabled)}`)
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

/** The menu: what is shared, each account's status, a choice of account and two buttons. */
function menu(
  accounts: readonly OwnAccount[],
  shared: DiscordSharing,
  { issued, selected, note }: { issued: number; selected: number | null; note?: string },
): { content: string; components: MessageComponents } {
  const shown = accounts.slice(0, MAX_CHOICES);
  const chosen = shown.find((account) => account.accountId === selected) ?? null;
  const content = [
    ...(note === undefined ? [] : [note, '']),
    sharingText(shared),
    '',
    '**Your accounts**',
    statusLines(accounts),
    '',
    'Choose an account, then turn posts on or off.',
  ].join('\n');
  const button = (enabled: boolean): MessageComponents[number]['components'][number] => ({
    type: ComponentType.Button,
    style: enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
    label: enabled ? 'Turn on' : 'Turn off',
    custom_id: `${POSTS_ID_PREFIX}${onOff(enabled)}:${chosen ? String(chosen.accountId) : 'none'}:${String(issued)}`,
    // Only the change that does something can be pressed.
    disabled: chosen === null || chosen.enabled === enabled,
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
            options: shown.map((account) => ({
              label: accountLabel(account).slice(0, 100),
              value: String(account.accountId),
              description: `Posts ${onOff(account.enabled)}`,
              default: account.accountId === chosen?.accountId,
            })),
          },
        ],
      },
      { type: ComponentType.ActionRow, components: [button(true), button(false)] },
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
  if (accountOption.toLowerCase() === ALL_ACCOUNTS) {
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
    return { kind: 'message', content: `${statusLines(targets)}\n\n${sharingText(own.sharing)}` };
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

  if (action === 'pick') {
    const picked = accounts.find((account) => String(account.accountId) === press.values[0]);
    return {
      kind: 'update',
      ...menu(accounts, own.sharing, { issued, selected: picked?.accountId ?? null }),
    };
  }
  if ((action !== 'on' && action !== 'off') || rest.length !== 2) return null;
  const account = accounts.find((candidate) => String(candidate.accountId) === rest[0]);
  if (!account) {
    return {
      kind: 'update',
      ...menu(accounts, own.sharing, {
        issued,
        selected: null,
        note: 'Choose one of your accounts first.',
      }),
    };
  }
  const enabled = action === 'on';
  setAccountPosts(context.db, { userId: own.userId, accountId: account.accountId, enabled, now });
  const updated = accounts.map((candidate) =>
    candidate.accountId === account.accountId ? { ...candidate, enabled } : candidate,
  );
  return {
    kind: 'update',
    ...menu(updated, own.sharing, {
      issued,
      selected: account.accountId,
      note: `Posts turned ${onOff(enabled)} for ${escapeMarkdown(accountLabel(account))}.`,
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
