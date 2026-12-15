import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import connected from '../../../../shared/fixtures/api/admin-discord-response/valid/connected.json';
import off from '../../../../shared/fixtures/api/admin-discord-response/valid/off.json';
import roles from '../../../../shared/fixtures/api/discord-roles-response/valid/roles.json';
import channels from '../../../../shared/fixtures/api/discord-channels-response/valid/channels.json';
import { mockApi, renderApp } from '@/test/render-app';

// Settings → Discord (admin): the bot's state, who may use `/fireside join`,
// and `/fireside api-key` (docs/discord.md). The connected fixture has both
// roles of the roles fixture chosen ("Clan members" and "Friends"), 3 days, no
// API keys for new users, and `/fireside api-key` on.

/** Bodies of the PATCH requests sent to /admin/discord. */
function patches(fetchMock: ReturnType<typeof mockApi>) {
  return fetchMock.mock.calls
    .filter(([url, init]) => url === '/api/v1/admin/discord' && init?.method === 'PATCH')
    .map(([, init]) => JSON.parse(init?.body as string) as unknown);
}

const connectedWith = (settings: object) => ({
  body: { ...connected, settings: { ...connected.settings, ...settings } },
});

describe('Settings → Discord', () => {
  it('says the bot is off, and that nobody can join yet', async () => {
    mockApi({ '/api/v1/admin/discord': { body: off } });
    renderApp('/settings/discord');
    expect(await screen.findByText(/^The Discord bot is off\./)).toBeTruthy();
    expect(screen.getByText('No role is chosen, so nobody can join yet.')).toBeTruthy();
    expect(screen.getByText(/they show up here once the bot is connected/)).toBeTruthy();
  });

  it('lists the roles from Discord and saves a change at once', async () => {
    const fetchMock = mockApi({
      '/api/v1/admin/discord': connectedWith({ joinRoleIds: ['10000000000000001'] }),
      '/api/v1/admin/discord/roles': { body: roles },
      'PATCH /api/v1/admin/discord': {
        body: { ...connected, settings: { ...connected.settings } },
      },
    });
    renderApp('/settings/discord');
    const user = userEvent.setup();
    expect(await screen.findByText('Connected')).toBeTruthy();
    const members = await screen.findByRole('switch', { name: 'Clan members' });
    const friends = screen.getByRole('switch', { name: 'Friends' });
    expect(members.getAttribute('aria-checked')).toBe('true');
    expect(friends.getAttribute('aria-checked')).toBe('false');
    await user.click(friends);
    await waitFor(() => {
      expect(patches(fetchMock)).toEqual([
        { joinRoleIds: ['10000000000000001', '10000000000000002'] },
      ]);
    });
  });

  it('warns when everyone in the server may join', async () => {
    const fetchMock = mockApi({
      '/api/v1/admin/discord': { body: connected },
      '/api/v1/admin/discord/roles': { body: roles },
      'PATCH /api/v1/admin/discord': connectedWith({ joinMode: 'everyone' }),
    });
    renderApp('/settings/discord');
    const user = userEvent.setup();
    const group = await screen.findByRole('radiogroup', { name: /Who can use/ });
    await user.click(within(group).getByRole('radio', { name: /Everyone in the server/ }));
    expect(
      await screen.findByText(/Only use this in a server where you know everyone\./),
    ).toBeTruthy();
    expect(patches(fetchMock)).toEqual([{ joinMode: 'everyone' }]);
    // The role list is not shown in this mode.
    expect(screen.queryByRole('switch', { name: 'Friends' })).toBeNull();
  });

  it('turns the api-key command off and on', async () => {
    const fetchMock = mockApi({
      '/api/v1/admin/discord': { body: connected },
      '/api/v1/admin/discord/roles': { body: roles },
      'PATCH /api/v1/admin/discord': connectedWith({ apiKeyCommand: false }),
    });
    renderApp('/settings/discord');
    const toggle = await screen.findByRole('switch', { name: /^Let users create API keys with/ });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await userEvent.setup().click(toggle);
    await waitFor(() => {
      expect(patches(fetchMock)).toEqual([{ apiKeyCommand: false }]);
    });
    expect(screen.getByText(/it passes through Discord\./)).toBeTruthy();
  });

  it('lists the routes, the waiting posts and the last failure', async () => {
    mockApi({
      '/api/v1/admin/discord': { body: connected },
      '/api/v1/admin/discord/roles': { body: roles },
      '/api/v1/admin/discord/channels': { body: channels },
    });
    renderApp('/settings/discord');
    const list = await screen.findByRole('list', { name: 'Routes' });
    expect(within(list).getByText('#drops')).toBeTruthy();
    expect(within(list).getByText('Valuable drops: one item worth at least 1M gp')).toBeTruthy();
    expect(
      within(list).getByRole('switch', { name: 'Post in #big-drops' }).getAttribute('aria-checked'),
    ).toBe('false');
    expect(screen.getByText('Discord answered 403 (50013)')).toBeTruthy();
    const names = screen.getByRole('radiogroup', { name: 'Name in posts' });
    expect(within(names).getByRole('radio', { name: /^Both/ }).getAttribute('aria-checked')).toBe(
      'true',
    );
  });

  it('adds a route for a channel from Discord, with the amount as typed', async () => {
    const fetchMock = mockApi({
      '/api/v1/admin/discord': { body: { ...connected, routes: [] } },
      '/api/v1/admin/discord/roles': { body: roles },
      '/api/v1/admin/discord/channels': { body: channels },
      'POST /api/v1/admin/discord/routes': { body: connected },
    });
    renderApp('/settings/discord');
    const user = userEvent.setup();
    expect(await screen.findByText('No routes yet, so nothing is posted.')).toBeTruthy();
    await user.click(await screen.findByRole('combobox', { name: 'Channel' }));
    await user.click(await screen.findByRole('option', { name: '#big-drops' }));
    const amount = screen.getByLabelText('Item worth at least');
    await user.clear(amount);
    await user.type(amount, 'lots');
    await user.click(screen.getByRole('button', { name: 'Add route' }));
    expect(await screen.findByText('Type an amount like 1M, 500K or 2500000.')).toBeTruthy();
    await user.clear(amount);
    await user.type(amount, '2.5m');
    await user.click(screen.getByRole('button', { name: 'Add route' }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls
          .filter(
            ([url, init]) => url === '/api/v1/admin/discord/routes' && init?.method === 'POST',
          )
          .map(([, init]) => JSON.parse(init?.body as string) as unknown),
      ).toEqual([{ channelId: '10000000000000011', type: 'valuable_drop', minValue: 2_500_000 }]);
    });
  });

  it('adds a route of another kind, without a minimum value', async () => {
    const fetchMock = mockApi({
      '/api/v1/admin/discord': { body: { ...connected, routes: [] } },
      '/api/v1/admin/discord/roles': { body: roles },
      '/api/v1/admin/discord/channels': { body: channels },
      'POST /api/v1/admin/discord/routes': { body: connected },
    });
    renderApp('/settings/discord');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('combobox', { name: 'Channel' }));
    await user.click(await screen.findByRole('option', { name: '#drops' }));
    await user.click(screen.getByRole('combobox', { name: 'What to post' }));
    await user.click(await screen.findByRole('option', { name: 'Pets' }));
    expect(screen.queryByLabelText('Item worth at least')).toBeNull();
    expect(screen.getByText('Posts a new pet (not a duplicate).')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Add route' }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls
          .filter(
            ([url, init]) => url === '/api/v1/admin/discord/routes' && init?.method === 'POST',
          )
          .map(([, init]) => JSON.parse(init?.body as string) as unknown),
      ).toEqual([{ channelId: '10000000000000010', type: 'pet' }]);
    });
  });

  it('sends a test message and says why Discord refused one', async () => {
    let refuse = false;
    mockApi({
      '/api/v1/admin/discord': { body: connected },
      '/api/v1/admin/discord/roles': { body: roles },
      '/api/v1/admin/discord/channels': { body: channels },
      'POST /api/v1/admin/discord/routes/1/test': () =>
        refuse
          ? Response.json(
              {
                error: {
                  code: 'CONFLICT',
                  message: 'The bot may not post in #drops: give it View Channel there',
                  details: [],
                },
              },
              { status: 409 },
            )
          : new Response(null, { status: 204 }),
    });
    renderApp('/settings/discord');
    const user = userEvent.setup();
    const list = await screen.findByRole('list', { name: 'Routes' });
    const [first] = within(list).getAllByRole('button', { name: 'Send test message' });
    if (!first) throw new Error('no button');
    await user.click(first);
    expect(await screen.findByText('Posted. Check #drops in Discord.')).toBeTruthy();
    refuse = true;
    await user.click(first);
    expect(
      await screen.findByText('The bot may not post in #drops: give it View Channel there'),
    ).toBeTruthy();
  });

  it('shows the shared weekly summary and how many players it needs', async () => {
    const fetchMock = mockApi({
      '/api/v1/admin/discord': {
        body: {
          ...connected,
          routes: [
            ...connected.routes,
            {
              id: 4,
              channelId: '10000000000000012',
              channelName: 'weekly',
              type: 'weekly_shared',
              minValue: null,
              enabled: true,
              createdAt: '2026-12-15T12:00:00.000Z',
            },
          ],
          weekly: { week: '2026-W50', status: 'skipped', players: 2, minPlayers: 3 },
        },
      },
      '/api/v1/admin/discord/roles': { body: roles },
      '/api/v1/admin/discord/channels': { body: channels },
      'PATCH /api/v1/admin/discord': connectedWith({ weeklyMinPlayers: 2 }),
    });
    renderApp('/settings/discord');
    const user = userEvent.setup();
    expect(
      await screen.findByText(
        'Week 50: not posted: too few players (2 players, at least 3 needed)',
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole('combobox', { name: 'Players needed' }));
    await user.click(await screen.findByRole('option', { name: '2' }));
    await waitFor(() => {
      expect(patches(fetchMock)).toEqual([{ weeklyMinPlayers: 2 }]);
    });
  });

  it('turns skipping old drops off', async () => {
    const fetchMock = mockApi({
      '/api/v1/admin/discord': { body: connected },
      '/api/v1/admin/discord/roles': { body: roles },
      '/api/v1/admin/discord/channels': { body: channels },
      'PATCH /api/v1/admin/discord': connectedWith({ skipOldDrops: false }),
    });
    renderApp('/settings/discord');
    await userEvent
      .setup()
      .click(
        await screen.findByRole('switch', { name: 'Skip posts about events older than 6 hours' }),
      );
    await waitFor(() => {
      expect(patches(fetchMock)).toEqual([{ skipOldDrops: false }]);
    });
  });

  it('shows how many emojis the bot made, and turns them off', async () => {
    const fetchMock = mockApi({
      '/api/v1/admin/discord': { body: connected },
      '/api/v1/admin/discord/roles': { body: roles },
      '/api/v1/admin/discord/channels': { body: channels },
      'PATCH /api/v1/admin/discord': connectedWith({ emojis: false }),
    });
    renderApp('/settings/discord');
    const toggle = await screen.findByRole('switch', {
      name: 'Show skill, boss and coin icons as emojis',
    });
    expect(screen.getByText('24 of 2,000')).toBeTruthy();
    await userEvent.setup().click(toggle);
    await waitFor(() => {
      expect(patches(fetchMock)).toEqual([{ emojis: false }]);
    });
  });
});
