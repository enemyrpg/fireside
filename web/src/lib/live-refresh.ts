import type { AccountScope, AccountSummary } from '@fireside/shared';
import { anyOnline } from './accounts';

// How the dashboard notices new data now that the plugin sends in batches (at
// login, at logout, on "Sync now", after a raid purple, and otherwise at most
// every hour): it polls only the small accounts list, and refreshes the page's
// data when an account's `lastIngestAt` moves. See "Data and fetching" in
// docs/design.md.

/** `GET /accounts` while any account shows as Online. */
export const ACCOUNTS_ONLINE_POLL_MS = 60_000;

/**
 * `GET /accounts` while no account is online: slow, so a dashboard left open
 * on another screen still notices a login without a focus event.
 */
export const ACCOUNTS_IDLE_POLL_MS = 5 * 60_000;

/** Interval for the accounts poll, read again after every fetch. */
export function accountsPollInterval(
  data: { accounts: readonly AccountSummary[] } | undefined,
): number {
  return anyOnline(data) ? ACCOUNTS_ONLINE_POLL_MS : ACCOUNTS_IDLE_POLL_MS;
}

/** When the server last received something per account (`lastIngestAt`). */
export type IngestMarks = ReadonlyMap<number, string | undefined>;

export function ingestMarks(accounts: readonly AccountSummary[]): IngestMarks {
  return new Map(accounts.map((account) => [account.id, account.lastIngestAt]));
}

/**
 * Whether new data has arrived since `previous`: an account received
 * something later, or a new account appeared. The first list (`previous`
 * undefined) is no news: the page fetched its own data with it.
 */
export function ingestAdvanced(previous: IngestMarks | undefined, next: IngestMarks): boolean {
  if (previous === undefined) return false;
  for (const [id, at] of next) {
    if (!previous.has(id)) return true;
    const before = previous.get(id);
    if (at !== undefined && (before === undefined || at > before)) return true;
  }
  return false;
}

function isScope(value: unknown): value is AccountScope {
  return value === 'all' || (typeof value === 'number' && Number.isSafeInteger(value));
}

/**
 * Queries whose data comes from what the plugin sends: every query by account
 * scope (the scope is the second part of every such key in `api/hooks.ts`),
 * and one session in detail. Never the accounts list itself, health, auth or
 * settings.
 */
export function isAccountDataQuery(queryKey: readonly unknown[]): boolean {
  const [name, scope] = queryKey;
  if (name === 'accounts') return false;
  return name === 'session' || isScope(scope);
}
