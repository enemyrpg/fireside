import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ICON_HINT_DISMISSED_KEY,
  ICON_HINT_TEXT,
  reportItemIcon,
  resetIconHint,
} from '@/lib/icon-hint';
import { SESSIONS_EMPTY } from '@/pages/SessionsPage';
import { mockApi, renderApp } from '@/test/render-app';
import { json } from '@/test/sessions';

// jsdom never loads or fails an image, so the tests report item icons themselves.

afterEach(() => {
  resetIconHint();
  localStorage.clear();
});

function renderSessions() {
  mockApi({ '/api/v1/accounts/1/sessions': () => json({ items: [], nextCursor: null }) });
  renderApp('/1/activity/sessions');
  return screen.findByText(SESSIONS_EMPTY);
}

describe('IconHint', () => {
  it('shows one hint when item icons fall back to initials, and remembers when it is closed', async () => {
    await renderSessions();
    expect(screen.queryByText(ICON_HINT_TEXT)).toBeNull();

    act(() => {
      reportItemIcon('failed');
      reportItemIcon('failed');
    });
    expect(await screen.findAllByText(ICON_HINT_TEXT)).toHaveLength(1);
    // In its own toaster, a landmark named apart from the other toasts'.
    const hints = screen.getByRole('region', { name: /^Hints/ });
    expect(within(hints).getByText(ICON_HINT_TEXT)).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Close toast' }));
    await waitFor(() => {
      expect(screen.queryByText(ICON_HINT_TEXT)).toBeNull();
    });
    expect(localStorage.getItem(ICON_HINT_DISMISSED_KEY)).toBe('1');
  });

  it('shows nothing once any item icon has loaded', async () => {
    await renderSessions();
    act(() => {
      reportItemIcon('loaded');
      reportItemIcon('failed');
    });
    // Give the toaster a moment: nothing comes.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(ICON_HINT_TEXT)).toBeNull();
  });

  it('never shows again after it was closed in this browser', async () => {
    localStorage.setItem(ICON_HINT_DISMISSED_KEY, '1');
    await renderSessions();
    act(() => {
      reportItemIcon('failed');
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(ICON_HINT_TEXT)).toBeNull();
  });
});
