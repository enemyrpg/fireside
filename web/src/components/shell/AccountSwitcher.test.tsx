import type { AccountsResponse } from '@fireside/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNTS_IDLE_POLL_MS, ACCOUNTS_ONLINE_POLL_MS } from '@/lib/live-refresh';
import { SESSIONS_EMPTY } from '@/pages/SessionsPage';
import { mockApi, renderApp } from '@/test/render-app';
import { json } from '@/test/sessions';

// "Online" in the account switcher follows the newest session and the last
// sync (75 minutes). The shell polls the accounts list every minute while an
// account is online and every 5 minutes otherwise, and refreshes the page's
// data when a sync arrives.

const NOW = '2026-11-11T12:00:00.000Z';

type Latest = AccountsResponse['accounts'][number]['latestSession'];

/**
 * Account 1 playing (open session, last sync at `lastIngestAt`, 30 s ago by
 * default); account 2 logged out yesterday.
 */
function accounts(latest: Latest, lastIngestAt = '2026-11-11T11:59:30.000Z'): AccountsResponse {
  return {
    accounts: [
      {
        id: 1,
        displayName: 'Test Main',
        accountType: 'IRONMAN',
        firstSeenAt: '2026-11-01T18:00:00.000Z',
        lastSeenAt: '2026-11-11T11:59:30.000Z',
        totalLevel: 1850,
        totalXp: 123456789,
        latestSession: latest,
        lastIngestAt,
      },
      {
        id: 2,
        displayName: 'Alt',
        accountType: 'NORMAL',
        firstSeenAt: '2026-11-01T18:00:00.000Z',
        lastSeenAt: '2026-11-10T12:00:00.000Z',
        totalLevel: null,
        totalXp: null,
        latestSession: {
          endedAt: '2026-11-10T12:00:00.000Z',
          endReason: 'logout',
          startReceived: true,
        },
        lastIngestAt: '2026-11-10T12:00:05.000Z',
      },
    ],
  };
}

const OPEN: Latest = { endedAt: null, endReason: null, startReceived: true };

/** How many times `path` was asked for. */
function requests(fetchMock: ReturnType<typeof mockApi>, path: string): number {
  return fetchMock.mock.calls.filter(([input]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return new URL(url, 'http://localhost').pathname === path;
  }).length;
}

const accountRequests = (fetchMock: ReturnType<typeof mockApi>) =>
  requests(fetchMock, '/api/v1/accounts');

const mainItem = () => screen.getByRole('menuitem', { name: /Test Main/ });

/** Lets the polling interval (and `useNow`) run for `ms`. */
async function pass(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  // Date and intervals only: Testing Library's own timeouts keep working.
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('AccountSwitcher online state', () => {
  it('shows offline within one poll after a logout, then polls every 5 minutes', async () => {
    let latest: Latest = OPEN;
    const fetchMock = mockApi({
      '/api/v1/accounts': () => json(accounts(latest)),
      '/api/v1/accounts/1/sessions': () => json({ items: [], nextCursor: null }),
    });
    renderApp('/1/activity/sessions');
    // The page also reads the accounts list, and its code loads in real time.
    // If it mounted while time is passed below, it would fetch the list once
    // (older than `staleTime` by then), which is not a poll. So wait for it.
    await screen.findByText(SESSIONS_EMPTY);
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });

    await user.click(await screen.findByRole('button', { name: /^Choose account/ }));
    const main = await screen.findByRole('menuitem', { name: /Test Main/ });
    expect(within(main).getByText('Online')).toBeTruthy();
    // Online: when the data last arrived.
    expect(within(main).getByText('Last synced just now')).toBeTruthy();
    const alt = screen.getByRole('menuitem', { name: /Alt/ });
    expect(within(alt).queryByText('Online')).toBeNull();
    expect(within(alt).getByText(/^Last seen /)).toBeTruthy();
    expect(within(alt).queryByText(/^Last synced/)).toBeNull();

    // The logout sync arrives with the next poll, a minute later.
    latest = { endedAt: '2026-11-11T12:00:10.000Z', endReason: 'logout', startReceived: true };
    const before = accountRequests(fetchMock);
    await pass(ACCOUNTS_ONLINE_POLL_MS);
    await waitFor(() => {
      expect(accountRequests(fetchMock)).toBe(before + 1);
    });
    await waitFor(() => {
      expect(within(mainItem()).queryByText('Online')).toBeNull();
    });
    expect(within(mainItem()).getByText(/^Last seen /)).toBeTruthy();

    // Nobody is online: the slow poll, so a login on another screen still shows.
    const after = accountRequests(fetchMock);
    await pass(ACCOUNTS_IDLE_POLL_MS - ACCOUNTS_ONLINE_POLL_MS);
    expect(accountRequests(fetchMock)).toBe(after);
    await pass(ACCOUNTS_ONLINE_POLL_MS);
    await waitFor(() => {
      expect(accountRequests(fetchMock)).toBe(after + 1);
    });
  });

  it('notices a login within the slow poll, then polls every minute', async () => {
    let latest: Latest = { endedAt: '2026-11-11T09:00:00.000Z', endReason: 'logout' };
    let lastIngestAt = '2026-11-11T09:00:05.000Z';
    const fetchMock = mockApi({
      '/api/v1/accounts': () => json(accounts(latest, lastIngestAt)),
      '/api/v1/accounts/1/sessions': () => json({ items: [], nextCursor: null }),
    });
    renderApp('/1/activity/sessions');
    await screen.findByText(SESSIONS_EMPTY);
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await user.click(await screen.findByRole('button', { name: /^Choose account/ }));
    expect(
      within(await screen.findByRole('menuitem', { name: /Test Main/ })).queryByText('Online'),
    ).toBeNull();

    // Logged in, with its first sync; the dashboard has no focus.
    latest = OPEN;
    lastIngestAt = '2026-11-11T12:01:00.000Z';
    await pass(ACCOUNTS_IDLE_POLL_MS);
    await waitFor(() => {
      expect(within(mainItem()).getByText('Online')).toBeTruthy();
    });

    const before = accountRequests(fetchMock);
    await pass(ACCOUNTS_ONLINE_POLL_MS);
    await waitFor(() => {
      expect(accountRequests(fetchMock)).toBe(before + 1);
    });
  });

  it('stays online across a world hop, and with a killed client until 75 minutes pass', async () => {
    let latest: Latest = {
      endedAt: '2026-11-11T11:59:50.000Z',
      endReason: 'hop',
      startReceived: true,
    };
    mockApi({
      '/api/v1/accounts': () => json(accounts(latest)),
      '/api/v1/accounts/1/sessions': () => json({ items: [], nextCursor: null }),
    });
    renderApp('/1/activity/sessions');
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await user.click(await screen.findByRole('button', { name: /^Choose account/ }));
    const main = await screen.findByRole('menuitem', { name: /Test Main/ });
    expect(within(main).getByText('Online')).toBeTruthy();

    // The next part starts, then the client is killed: the session stays open,
    // and nothing arrives after 11:59:30.
    latest = OPEN;
    await pass(ACCOUNTS_ONLINE_POLL_MS);
    expect(within(mainItem()).getByText('Online')).toBeTruthy();
    // Still online an hour on: the plugin syncs at most every hour.
    await pass(60 * 60_000);
    expect(within(mainItem()).getByText('Online')).toBeTruthy();
    // 75 minutes after the last sync it is offline.
    await pass(15 * 60_000);
    await waitFor(() => {
      expect(within(mainItem()).queryByText('Online')).toBeNull();
    });
  });

  it('fetches the page again when a sync arrives, and not when nothing has', async () => {
    let lastIngestAt = '2026-11-11T11:59:30.000Z';
    const fetchMock = mockApi({
      '/api/v1/accounts': () => json(accounts(OPEN, lastIngestAt)),
      '/api/v1/accounts/1/sessions': () => json({ items: [], nextCursor: null }),
    });
    renderApp('/1/activity/sessions');
    await screen.findByText(SESSIONS_EMPTY);
    const sessions = () => requests(fetchMock, '/api/v1/accounts/1/sessions');
    const first = sessions();

    // A poll with nothing new: the page is not fetched again.
    await pass(ACCOUNTS_ONLINE_POLL_MS);
    await waitFor(() => {
      expect(accountRequests(fetchMock)).toBeGreaterThanOrEqual(2);
    });
    expect(sessions()).toBe(first);

    // A sync arrives: the next poll sees it, and the page fetches again, once.
    lastIngestAt = '2026-11-11T12:01:30.000Z';
    await pass(ACCOUNTS_ONLINE_POLL_MS);
    await waitFor(() => {
      expect(sessions()).toBe(first + 1);
    });
    await pass(ACCOUNTS_ONLINE_POLL_MS);
    expect(sessions()).toBe(first + 1);
  });
});
