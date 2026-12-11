import type { AccountSummary } from '@fireside/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  ACCOUNTS_IDLE_POLL_MS,
  ACCOUNTS_ONLINE_POLL_MS,
  accountsPollInterval,
  ingestAdvanced,
  ingestMarks,
  isAccountDataQuery,
} from './live-refresh';

const NOW = Date.parse('2026-11-11T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function account(id: number, lastIngestAt: string | undefined, open = true): AccountSummary {
  return {
    id,
    displayName: `Account ${String(id)}`,
    accountType: 'NORMAL',
    firstSeenAt: '2026-11-01T18:00:00.000Z',
    lastSeenAt: lastIngestAt ?? '2026-11-01T18:00:00.000Z',
    totalLevel: null,
    totalXp: null,
    latestSession: open
      ? { endedAt: null, endReason: null, startReceived: true }
      : { endedAt: ago(90), endReason: 'logout', startReceived: true },
    ...(lastIngestAt === undefined ? {} : { lastIngestAt }),
  };
}

describe('accountsPollInterval', () => {
  it('polls every minute while an account is online', () => {
    vi.useFakeTimers({ now: NOW });
    try {
      expect(accountsPollInterval({ accounts: [account(1, ago(80)), account(2, ago(5))] })).toBe(
        ACCOUNTS_ONLINE_POLL_MS,
      );
      expect(ACCOUNTS_ONLINE_POLL_MS).toBe(60_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a slow poll every 5 minutes while nobody is online, so a login is noticed', () => {
    vi.useFakeTimers({ now: NOW });
    try {
      expect(accountsPollInterval({ accounts: [account(1, ago(80))] })).toBe(ACCOUNTS_IDLE_POLL_MS);
      expect(accountsPollInterval({ accounts: [account(1, ago(5), false)] })).toBe(
        ACCOUNTS_IDLE_POLL_MS,
      );
      expect(accountsPollInterval({ accounts: [] })).toBe(ACCOUNTS_IDLE_POLL_MS);
      expect(accountsPollInterval(undefined)).toBe(ACCOUNTS_IDLE_POLL_MS);
      expect(ACCOUNTS_IDLE_POLL_MS).toBe(5 * 60_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ingestAdvanced', () => {
  const before = ingestMarks([account(1, ago(30)), account(2, undefined)]);

  it('is no news on the first list', () => {
    expect(ingestAdvanced(undefined, before)).toBe(false);
  });

  it('is no news when nothing has arrived since', () => {
    expect(ingestAdvanced(before, ingestMarks([account(1, ago(30)), account(2, undefined)]))).toBe(
      false,
    );
  });

  it('is news when an account received something later', () => {
    expect(ingestAdvanced(before, ingestMarks([account(1, ago(1)), account(2, undefined)]))).toBe(
      true,
    );
    expect(ingestAdvanced(before, ingestMarks([account(1, ago(30)), account(2, ago(1))]))).toBe(
      true,
    );
  });

  it('is news when a new account appears', () => {
    expect(
      ingestAdvanced(
        before,
        ingestMarks([account(1, ago(30)), account(2, undefined), account(3, ago(1))]),
      ),
    ).toBe(true);
  });
});

describe('isAccountDataQuery', () => {
  it('refreshes data by account scope and session detail', () => {
    expect(isAccountDataQuery(['sessions', 'all', {}])).toBe(true);
    expect(isAccountDataQuery(['gains', 2, { period: 'week' }])).toBe(true);
    expect(isAccountDataQuery(['raid-splits', 1, {}])).toBe(true);
    expect(isAccountDataQuery(['session', '01933c40-0000-7aaa-bbbb-000000000001'])).toBe(true);
  });

  it('leaves the accounts list, health, auth and settings alone', () => {
    expect(isAccountDataQuery(['accounts'])).toBe(false);
    expect(isAccountDataQuery(['health'])).toBe(false);
    expect(isAccountDataQuery(['auth', 'me'])).toBe(false);
    expect(isAccountDataQuery(['admin', 'keys'])).toBe(false);
  });
});
