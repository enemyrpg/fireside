import { useMemo } from 'react';
import { useAccounts } from '@/api/hooks';
import { onlineAccountIds } from '@/lib/accounts';
import { useNow } from './useNow';

/**
 * Accounts that show as Online now (`isOnline`), for the session lists: an
 * open session is Live only for these, else "Not synced yet". Read from the
 * shared accounts list and the clock, so it changes as the list polls and
 * when the online limit passes.
 */
export function useOnlineAccountIds(): ReadonlySet<number> {
  const accounts = useAccounts().data?.accounts;
  const now = useNow();
  return useMemo(() => onlineAccountIds(accounts ?? [], now), [accounts, now]);
}
