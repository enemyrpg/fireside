import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import authLocal from '../../../../shared/fixtures/api/auth-me-response/valid/local.json';
import healthFixture from '../../../../shared/fixtures/api/health-response/valid/health.json';
import { setNumberLocale } from '@/format';
import { mockApi, renderApp, type MockAnswer } from '@/test/render-app';

// Settings → Profile → Number format, in local mode (the default of mockApi):
// the local user has no format of their own, the server default is de-DE.

const NBSP = ' ';
const healthDe: MockAnswer = { body: { ...healthFixture, numberLocale: 'de-DE' } };
const saved = (numberLocale: string | null): MockAnswer => ({
  body: { ...authLocal.user, numberLocale },
});
const serverError: MockAnswer = {
  status: 500,
  body: { error: { code: 'INTERNAL_ERROR', message: 'Internal server error', details: [] } },
};

function patches(fetchMock: ReturnType<typeof mockApi>) {
  return fetchMock.mock.calls
    .filter(([url, init]) => url === '/api/v1/auth/me' && init?.method === 'PATCH')
    .map(([, init]) => JSON.parse(init?.body as string) as unknown);
}

const group = () => screen.findByRole('radiogroup', { name: 'Number format' });
const option = (name: RegExp) => screen.getByRole('radio', { name });
const checked = (radios: HTMLElement) =>
  within(radios)
    .getAllByRole('radio')
    .filter((radio) => radio.getAttribute('aria-checked') === 'true');

/**
 * Opens Profile in a new app, as after a reload but with the same modules: a
 * focus flag left set would move focus to the card. (A navigation doesn't show
 * it: the page heading takes focus after the card.)
 */
async function reopenProfile() {
  cleanup();
  renderApp('/settings');
  await group();
  // Effects have run once the group is there; give a late focus a moment.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const focusedRadio = () => document.activeElement?.getAttribute('role') === 'radio';

afterEach(() => {
  setNumberLocale('en-GB');
});

describe('Settings → Profile → Number format', () => {
  it('marks "Server default" with the example of the actual server default', async () => {
    mockApi({ '/api/v1/health': healthDe });
    renderApp('/settings');
    const radios = await group();
    const labels = within(radios)
      .getAllByRole('radio')
      .map((radio) => radio.textContent);
    expect(labels).toEqual([
      'Server default1.234.567,8',
      '1,234,567.8Comma and point',
      '1.234.567,8Point and comma',
      `1${NBSP}234${NBSP}567,8Space and comma`,
    ]);
    expect(checked(radios)).toEqual([option(/^Server default/)]);
  });

  it('saves a choice and shows numbers in it at once, keeping the page and its place', async () => {
    const fetchMock = mockApi({
      '/api/v1/health': healthDe,
      'PATCH /api/v1/auth/me': saved('nb-NO'),
    });
    const { router } = renderApp('/settings');
    const user = userEvent.setup();
    await group();
    window.scrollTo(0, 900);

    await user.click(option(/^1\s234\s567,8/));
    expect(patches(fetchMock)).toEqual([{ numberLocale: 'nb-NO' }]);
    await waitFor(() => {
      expect(checked(screen.getByRole('radiogroup', { name: 'Number format' }))).toEqual([
        option(/^1\s234\s567,8/),
      ]);
    });
    // Same URL, same Settings tab, same scroll position, and the chosen option keeps focus.
    expect(router.state.location.pathname).toBe('/settings');
    expect(screen.getByRole('button', { name: 'Settings section: Profile' })).toBeTruthy();
    expect(window.scrollY).toBe(900);
    expect(document.activeElement).toBe(option(/^1\s234\s567,8/));

    // A number elsewhere, without a reload: same router, same app.
    await router.navigate('/settings/accounts');
    expect(await screen.findByText(/total level 1\s850/)).toBeTruthy();
  });

  it('only moves focus with the arrow keys; Enter or Space saves', async () => {
    const fetchMock = mockApi({
      '/api/v1/health': healthDe,
      'PATCH /api/v1/auth/me': saved('en-GB'),
    });
    renderApp('/settings');
    const user = userEvent.setup();
    const radios = await group();
    option(/^Server default/).focus();

    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(option(/^1,234,567\.8/));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(option(/^1\s234\s567,8/));
    await user.keyboard('{Home}');
    await user.keyboard('{ArrowRight}');
    expect(patches(fetchMock)).toEqual([]);
    expect(checked(radios)).toEqual([option(/^Server default/)]);

    await user.keyboard('{Enter}');
    expect(patches(fetchMock)).toEqual([{ numberLocale: 'en-GB' }]);
    await waitFor(() => {
      expect(checked(screen.getByRole('radiogroup', { name: 'Number format' }))).toEqual([
        option(/^1,234,567\.8/),
      ]);
    });
    expect(document.activeElement).toBe(option(/^1,234,567\.8/));
  });

  it('goes back to the server default', async () => {
    const fetchMock = mockApi({
      '/api/v1/health': healthDe,
      '/api/v1/auth/me': {
        body: { ...authLocal, user: { ...authLocal.user, numberLocale: 'en-GB' } },
      },
      'PATCH /api/v1/auth/me': saved(null),
    });
    renderApp('/settings');
    const user = userEvent.setup();
    expect(checked(await group())).toEqual([option(/^1,234,567\.8/)]);
    await user.click(option(/^Server default/));
    expect(patches(fetchMock)).toEqual([{ numberLocale: null }]);
    await waitFor(() => {
      expect(checked(screen.getByRole('radiogroup', { name: 'Number format' }))).toEqual([
        option(/^Server default/),
      ]);
    });
  });

  it('shows the error and keeps the old choice when saving fails', async () => {
    mockApi({ '/api/v1/health': healthDe, 'PATCH /api/v1/auth/me': serverError });
    renderApp('/settings');
    const user = userEvent.setup();
    await group();
    await user.click(option(/^1,234,567\.8/));
    expect((await screen.findByRole('alert')).textContent).toBe(
      "Couldn't save the number format. Try again.",
    );
    expect(checked(screen.getByRole('radiogroup', { name: 'Number format' }))).toEqual([
      option(/^Server default/),
    ]);
  });

  it('moves focus to the chosen option only once, after a successful save', async () => {
    mockApi({ '/api/v1/health': healthDe, 'PATCH /api/v1/auth/me': saved('en-GB') });
    renderApp('/settings');
    const user = userEvent.setup();
    await group();
    await user.click(option(/^1,234,567\.8/));
    await waitFor(() => {
      expect(document.activeElement).toBe(option(/^1,234,567\.8/));
    });

    // The flag was used up: opening Profile again doesn't move focus to the card.
    await reopenProfile();
    expect(focusedRadio()).toBe(false);
  });

  it("doesn't set the focus flag when the format in use stays the same", async () => {
    // The server default is de-DE; choosing de-DE itself saves without a re-render.
    const fetchMock = mockApi({
      '/api/v1/health': healthDe,
      'PATCH /api/v1/auth/me': saved('de-DE'),
    });
    renderApp('/settings');
    const user = userEvent.setup();
    await group();
    await user.click(option(/^1\.234\.567,8/));
    expect(patches(fetchMock)).toEqual([{ numberLocale: 'de-DE' }]);
    await waitFor(() => {
      expect(checked(screen.getByRole('radiogroup', { name: 'Number format' }))).toEqual([
        option(/^1\.234\.567,8/),
      ]);
    });

    await reopenProfile();
    expect(focusedRadio()).toBe(false);
  });

  it('doesn\'t set the focus flag for "Server default" when it equals the own choice', async () => {
    const fetchMock = mockApi({
      '/api/v1/health': healthDe,
      '/api/v1/auth/me': {
        body: { ...authLocal, user: { ...authLocal.user, numberLocale: 'de-DE' } },
      },
      'PATCH /api/v1/auth/me': saved(null),
    });
    renderApp('/settings');
    const user = userEvent.setup();
    await group();
    await user.click(option(/^Server default/));
    expect(patches(fetchMock)).toEqual([{ numberLocale: null }]);
    await waitFor(() => {
      expect(checked(screen.getByRole('radiogroup', { name: 'Number format' }))).toEqual([
        option(/^Server default/),
      ]);
    });

    await reopenProfile();
    expect(focusedRadio()).toBe(false);
  });

  it("doesn't move focus to the card after a failed save", async () => {
    mockApi({ '/api/v1/health': healthDe, 'PATCH /api/v1/auth/me': serverError });
    renderApp('/settings');
    const user = userEvent.setup();
    await group();
    await user.click(option(/^1,234,567\.8/));
    await screen.findByRole('alert');

    await reopenProfile();
    expect(focusedRadio()).toBe(false);
  });
});
