import { BRANDING } from '@fireside/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import newCode from '../../../../shared/fixtures/api/discord-link-code-response/valid/code.json';
import linked from '../../../../shared/fixtures/api/discord-link-status-response/valid/linked.json';
import off from '../../../../shared/fixtures/api/discord-link-status-response/valid/off.json';
import twoAccounts from '../../../../shared/fixtures/api/discord-posts-response/valid/two-accounts.json';
import unavailable from '../../../../shared/fixtures/api/discord-posts-response/valid/unavailable.json';
import { DISCORD_LINK_KEY } from '@/api/auth';
import { mockApi, renderApp, type MockAnswer } from '@/test/render-app';

// Settings → Profile → Discord (docs/discord.md). The code fixture is K7MQ-2XZP,
// valid until 12:10 UTC; the clock here is 12:00.

const notLinked: MockAnswer = { body: { ...off, enabled: true } };
const COMMAND = `/${BRANDING.shortName}`;

afterEach(() => {
  vi.useRealTimers();
});

function calls(fetchMock: ReturnType<typeof mockApi>, method: string, path: string) {
  return fetchMock.mock.calls.filter(
    ([url, init]) => url === `/api/v1${path}` && (init?.method ?? 'GET') === method,
  );
}

const card = () => screen.findByRole('heading', { name: 'Discord' });

describe('Settings → Profile → Discord', () => {
  it('is not shown while the bot is off', async () => {
    mockApi();
    renderApp('/settings');
    await screen.findByRole('heading', { name: 'Time zone' });
    expect(screen.queryByRole('heading', { name: 'Discord' })).toBeNull();
  });

  it('lets a linked user unlink while the bot is off', async () => {
    let status: unknown = { ...linked, enabled: false };
    const fetchMock = mockApi({
      '/api/v1/auth/discord': () => Response.json(status),
      'DELETE /api/v1/auth/discord/link': () => {
        status = off;
        return new Response(null, { status: 204 });
      },
    });
    renderApp('/settings');
    const user = userEvent.setup();
    await card();
    await screen.findByText(/The Discord bot is off on this server\./);
    await user.click(screen.getByRole('button', { name: 'Unlink Discord account' }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Discord' })).toBeNull();
    });
    expect(calls(fetchMock, 'DELETE', '/auth/discord/link')).toHaveLength(1);
  });

  it('makes a code and shows it with the command to copy', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-15T12:00:00.000Z') });
    let status: unknown = notLinked.body;
    const fetchMock = mockApi({
      '/api/v1/auth/discord': () => Response.json(status),
      'POST /api/v1/auth/discord/link-code': () => {
        status = { ...off, enabled: true, codeExpiresAt: newCode.expiresAt };
        return Response.json(newCode);
      },
    });
    renderApp('/settings');
    const user = userEvent.setup();
    await card();
    screen.getByText(/^Not linked\./);
    await user.click(screen.getByRole('button', { name: 'Link Discord account' }));

    const code = await screen.findByRole('region', { name: 'Link code' });
    within(code).getByText('K7MQ-2XZP');
    within(code).getByText(/10 minutes left/);
    within(code).getByRole('button', { name: 'Copy command' });
    within(code).getByText(`${COMMAND} link`);
    expect(calls(fetchMock, 'POST', '/auth/discord/link-code')).toHaveLength(1);
  });

  it('no longer shows a code once it is used, also after unlinking', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-15T12:00:00.000Z') });
    let status: unknown = notLinked.body;
    mockApi({
      '/api/v1/auth/discord': () => Response.json(status),
      'POST /api/v1/auth/discord/link-code': () => {
        status = { ...off, enabled: true, codeExpiresAt: newCode.expiresAt };
        return Response.json(newCode);
      },
      'DELETE /api/v1/auth/discord/link': () => {
        status = { ...off, enabled: true };
        return new Response(null, { status: 204 });
      },
    });
    const { queryClient } = renderApp('/settings');
    const user = userEvent.setup();
    await card();
    await user.click(screen.getByRole('button', { name: 'Link Discord account' }));
    await screen.findByRole('region', { name: 'Link code' });

    // The code is used in Discord; the card asks again (every 5 s in the app).
    status = linked;
    await queryClient.invalidateQueries({ queryKey: DISCORD_LINK_KEY });
    await user.click(await screen.findByRole('button', { name: 'Unlink Discord account' }));
    await screen.findByText(/^Not linked\./);
    expect(screen.queryByRole('region', { name: 'Link code' })).toBeNull();
    expect(screen.queryByText('K7MQ-2XZP')).toBeNull();
  });

  it('shows the link and unlinks', async () => {
    let status: unknown = linked;
    const fetchMock = mockApi({
      '/api/v1/auth/discord': () => Response.json(status),
      'DELETE /api/v1/auth/discord/link': () => {
        status = { ...off, enabled: true };
        return new Response(null, { status: 204 });
      },
    });
    renderApp('/settings');
    const user = userEvent.setup();
    await card();
    // The user sees the Discord account admins see.
    expect((await screen.findByText(/^Linked to your Discord account/)).textContent).toMatch(
      /^Linked to your Discord account @ola\.nordmann since /,
    );
    await user.click(screen.getByRole('button', { name: 'Unlink Discord account' }));
    await screen.findByText(/^Not linked\./);
    expect(calls(fetchMock, 'DELETE', '/auth/discord/link')).toHaveLength(1);
  });

  it('says why a code could not be made', async () => {
    mockApi({
      '/api/v1/auth/discord': notLinked,
      'POST /api/v1/auth/discord/link-code': {
        status: 409,
        body: {
          error: { code: 'CONFLICT', message: 'Already linked to a Discord account', details: [] },
        },
      },
    });
    renderApp('/settings');
    const user = userEvent.setup();
    await card();
    await user.click(screen.getByRole('button', { name: 'Link Discord account' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe('Already linked to a Discord account');
    });
  });

  it('lets you turn posts on and off per account once the admin has a route', async () => {
    const fetchMock = mockApi({
      '/api/v1/auth/discord': { body: linked },
      '/api/v1/auth/discord/posts': { body: twoAccounts },
      'PUT /api/v1/auth/discord/posts/2': {
        body: {
          ...twoAccounts,
          accounts: twoAccounts.accounts.map((account) => ({ ...account, enabled: true })),
        },
      },
    });
    renderApp('/settings');
    const user = userEvent.setup();
    const section = await screen.findByRole('region', { name: 'Posts in Discord' });
    expect(
      within(section).getByRole('switch', { name: 'Zezima' }).getAttribute('aria-checked'),
    ).toBe('true');
    // What the admin chose, read-only, without channel IDs.
    const shared = within(section).getByRole('region', { name: 'What is shared' });
    expect(
      within(shared)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Valuable drops: one item worth at least 1M gp, in #drops',
      'Valuable drops: one item worth at least 50M gp, in #big-drops',
      'Pets: a new pet (not a duplicate), in #achievements',
      "Weekly summary (shared): last week's total for everyone with posts on, on Mondays, without names, when at least 3 players took part, in #weekly",
      "Weekly summary (per account): an account's own last week, on Mondays, for accounts whose user said yes, in #weekly",
    ]);
    expect(shared.textContent).toContain(
      'Posts show your OSRS name and your Discord name as a mention',
    );
    expect(shared.textContent).toContain('more than 6 hours late are not posted');
    expect(within(shared).queryByRole('switch')).toBeNull();
    // The weekly summary, only under an account with posts on.
    expect(
      within(section).queryByRole('switch', { name: "Also post Account 2's weekly summary" }),
    ).toBeNull();
    // An account whose name isn't known yet.
    await user.click(within(section).getByRole('switch', { name: 'Account 2' }));
    await waitFor(() => {
      expect(
        calls(fetchMock, 'PUT', '/auth/discord/posts/2').map(
          ([, init]) => JSON.parse(init?.body as string) as unknown,
        ),
      ).toEqual([{ enabled: true }]);
    });
    const weekly = within(section).getByRole('switch', {
      name: "Also post Zezima's weekly summary",
    });
    expect(weekly.getAttribute('aria-checked')).toBe('true');
  });

  it('turns an account’s own weekly summary off', async () => {
    const fetchMock = mockApi({
      '/api/v1/auth/discord': { body: linked },
      '/api/v1/auth/discord/posts': { body: twoAccounts },
      'PUT /api/v1/auth/discord/posts/1': { body: twoAccounts },
    });
    renderApp('/settings');
    const section = await screen.findByRole('region', { name: 'Posts in Discord' });
    await userEvent
      .setup()
      .click(within(section).getByRole('switch', { name: "Also post Zezima's weekly summary" }));
    await waitFor(() => {
      expect(
        calls(fetchMock, 'PUT', '/auth/discord/posts/1').map(
          ([, init]) => JSON.parse(init?.body as string) as unknown,
        ),
      ).toEqual([{ weekly: false }]);
    });
  });

  it('shows nothing about posts while the admin has no route', async () => {
    mockApi({
      '/api/v1/auth/discord': { body: linked },
      '/api/v1/auth/discord/posts': { body: unavailable },
    });
    renderApp('/settings');
    await screen.findByText(/^Linked to your Discord account/);
    expect(screen.queryByRole('region', { name: 'Posts in Discord' })).toBeNull();
  });
});
