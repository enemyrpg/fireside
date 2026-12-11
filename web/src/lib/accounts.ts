import {
  isOnline as sharedIsOnline,
  ONLINE_LIMIT_MS,
  type AccountScope,
  type AccountSummary,
} from '@fireside/shared';
import { formatAccountType } from '@/format';
import { isSessionLive } from './session-stats';
import { readStorage, writeStorage } from './storage';

// Account helpers shared by the shell and pages.

/** Settings → OSRS accounts, where an account's collection log source is turned on. */
export const SETTINGS_ACCOUNTS_PATH = '/settings/accounts';

/** `localStorage` key for the last chosen account (`all` or an ID). */
export const LAST_ACCOUNT_KEY = 'lastAccount';

/** Account colours `--acc-1` … `--acc-5`; from the sixth account on, "Other" (`--afk`). */
export const ACCOUNT_COLOR_COUNT = 5;

/** Parses `:acc` from the URL: `all` or a positive whole number. `null` for anything else. */
export function parseScope(value: string | undefined): AccountScope | null {
  if (value === 'all') return 'all';
  if (value === undefined || !/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  // Larger numbers lose precision, so they would name a different account.
  return Number.isSafeInteger(id) ? id : null;
}

/**
 * Colour of an account: by ascending account ID, never by rank or position on
 * the page, so it is the same everywhere. Returns a CSS colour (`var(--acc-2)`).
 */
export function accountColor(accountId: number, accounts: readonly { id: number }[]): string {
  return accountColors(accounts).get(accountId) ?? OTHER_COLOR;
}

/** Colour for accounts from the sixth on, and for IDs not in the list. */
const OTHER_COLOR = 'var(--afk)';

/**
 * Every account's colour (see `accountColor`) at once, for pages that colour
 * many rows: one sort instead of one per dot. IDs not in the map get `--afk`.
 */
export function accountColors(accounts: readonly { id: number }[]): ReadonlyMap<number, string> {
  const ids = accounts.map((account) => account.id).sort((a, b) => a - b);
  return new Map(
    ids.map((id, index) => [
      id,
      index < ACCOUNT_COLOR_COUNT ? `var(--acc-${String(index + 1)})` : OTHER_COLOR,
    ]),
  );
}

/** Name to show. Accounts seen before their first `session.start` have none yet. */
export function accountName(account: Pick<AccountSummary, 'displayName'>): string {
  return account.displayName ?? 'Unknown account';
}

/**
 * Name of an account by ID. An ID missing from the list (an account added
 * after the list was loaded) shows as `Account 123`.
 */
export function accountNameById(
  accountId: number,
  accounts: readonly Pick<AccountSummary, 'id' | 'displayName'>[],
): string {
  const account = accounts.find((item) => item.id === accountId);
  return account ? accountName(account) : `Account ${String(accountId)}`;
}

/**
 * What every account card shows about its account (`AccountCards`, for `all`
 * on Bank and Quests & diaries): name, colour, and the account type as text,
 * left out when unknown or a normal account.
 */
export function accountCardInfo(
  accountId: number,
  accounts: readonly Pick<AccountSummary, 'id' | 'displayName' | 'accountType'>[],
): { accountId: number; name: string; color: string; type: string | undefined } {
  const account = accounts.find((item) => item.id === accountId);
  return {
    accountId,
    name: accountNameById(accountId, accounts),
    color: accountColor(accountId, accounts),
    type:
      account?.accountType != null && account.accountType !== 'NORMAL'
        ? formatAccountType(account.accountType)
        : undefined,
  };
}

/**
 * Online: the shared rule (`isOnline` in `shared/src/sessions.ts`: the newest
 * session is open, its `session.start` has arrived, and the server received
 * something from the account less than `ONLINE_LIMIT_MS` ago), plus one grace
 * for the dashboard only: a newest session ended by a world hop under 2
 * minutes ago still counts, so a poll that lands between the two parts of a
 * hop (a plugin that sends them apart) never flickers to offline. See
 * "Online" in docs/design.md.
 */
export function isOnline(
  account: Pick<AccountSummary, 'lastIngestAt' | 'latestSession'>,
  now: number,
): boolean {
  const { latestSession, lastIngestAt } = account;
  if (sharedIsOnline(latestSession, lastIngestAt, now)) return true;
  return (
    latestSession !== null &&
    latestSession.endReason === 'hop' &&
    lastIngestAt !== undefined &&
    now - Date.parse(lastIngestAt) < ONLINE_LIMIT_MS &&
    isSessionLive(latestSession, now)
  );
}

/** IDs of the accounts that show as Online at `now`. */
export function onlineAccountIds(
  accounts: readonly Pick<AccountSummary, 'id' | 'lastIngestAt' | 'latestSession'>[],
  now: number,
): Set<number> {
  return new Set(accounts.filter((account) => isOnline(account, now)).map((account) => account.id));
}

/**
 * Whether any account shows as online, with the current clock: the accounts
 * poll is faster then (`accountsPollInterval`).
 */
export function anyOnline(data: { accounts: readonly AccountSummary[] } | undefined): boolean {
  const now = Date.now();
  return (data?.accounts ?? []).some((account) => isOnline(account, now));
}

export function readLastAccount(): AccountScope | null {
  return parseScope(readStorage(LAST_ACCOUNT_KEY) ?? undefined);
}

export function storeLastAccount(scope: AccountScope): void {
  writeStorage(LAST_ACCOUNT_KEY, String(scope));
}

/** Replaces the account segment of an account path (`/1/sessions?x` -> `/all/sessions?x`). */
export function switchAccountPath(pathname: string, search: string, scope: AccountScope): string {
  const rest = pathname.split('/').slice(2).join('/');
  return `/${String(scope)}${rest ? `/${rest}` : ''}${search}`;
}

/**
 * Account scope around a session's detail page (shell, menu links, "← Sessions"):
 * `all` when that was the last choice (the user came from the combined list),
 * otherwise the session's own account, not whichever account was chosen last.
 */
export function sessionScope(sessionAccountId: number, last: AccountScope | null): AccountScope {
  return last === 'all' ? 'all' : sessionAccountId;
}
