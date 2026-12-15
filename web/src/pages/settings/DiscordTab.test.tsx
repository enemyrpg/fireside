import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import connected from '../../../../shared/fixtures/api/admin-discord-response/valid/connected.json';
import off from '../../../../shared/fixtures/api/admin-discord-response/valid/off.json';
import roles from '../../../../shared/fixtures/api/discord-roles-response/valid/roles.json';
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
});
