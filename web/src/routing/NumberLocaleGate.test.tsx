import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import authLocal from '../../../shared/fixtures/api/auth-me-response/valid/local.json';
import authLoggedIn from '../../../shared/fixtures/api/auth-me-response/valid/logged-in.json';
import healthFixture from '../../../shared/fixtures/api/health-response/valid/health.json';
import { AUTH_ME_KEY } from '@/api/auth';
import { createQueryClient } from '@/api/query-client';
import { formatInt, setNumberLocale } from '@/format';
import { json } from '@/test/sessions';
import { mockApi } from '@/test/render-app';
import { NumberLocaleGate } from './NumberLocaleGate';

// Everything runs under StrictMode, as in main.tsx: renders and effects run
// twice there, so a format set too late or a remount too many would show.

const NBSP = ' ';
const healthDe = { ...healthFixture, numberLocale: 'de-DE' };
const serverError = {
  status: 500,
  body: { error: { code: 'INTERNAL_ERROR', message: 'Internal server error', details: [] } },
};

/** Every text the probe rendered, and how often it mounted (effects, so StrictMode counts double). */
let rendered: string[] = [];
let mounts = 0;

function Probe() {
  const text = formatInt(1_234_567);
  rendered.push(text);
  useEffect(() => {
    mounts++;
  }, []);
  return <p data-testid="probe">{text}</p>;
}

/** An answer held until the test sends it; a new Response per request (StrictMode asks twice). */
function held() {
  let send: (body: unknown) => void = () => undefined;
  const promise = new Promise<unknown>((resolve) => {
    send = resolve;
  });
  return {
    answer: () => promise.then((body) => json(body)),
    send: (body: unknown) => {
      send(body);
    },
  };
}

function renderGate(): QueryClient {
  const client = createQueryClient();
  render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <NumberLocaleGate>
          <Probe />
        </NumberLocaleGate>
      </QueryClientProvider>
    </StrictMode>,
  );
  return client;
}

afterEach(() => {
  rendered = [];
  mounts = 0;
  setNumberLocale('en-GB');
});

describe('NumberLocaleGate', () => {
  it("uses the user's own format over the server default", async () => {
    mockApi({ '/api/v1/auth/me': { body: authLoggedIn }, '/api/v1/health': { body: healthDe } });
    renderGate();
    expect((await screen.findByTestId('probe')).textContent).toBe(`1${NBSP}234${NBSP}567`);
    expect(new Set(rendered)).toEqual(new Set([`1${NBSP}234${NBSP}567`]));
  });

  it('falls back to the server default when the user has none', async () => {
    mockApi({ '/api/v1/auth/me': { body: authLocal }, '/api/v1/health': { body: healthDe } });
    renderGate();
    expect((await screen.findByTestId('probe')).textContent).toBe('1.234.567');
    expect(new Set(rendered)).toEqual(new Set(['1.234.567']));
  });

  it('renders nothing before /auth/me has loaded', async () => {
    const me = held();
    mockApi({ '/api/v1/auth/me': me.answer, '/api/v1/health': { body: healthDe } });
    renderGate();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('probe')).toBeNull();
    expect(rendered).toEqual([]);

    me.send(authLoggedIn);
    expect((await screen.findByTestId('probe')).textContent).toBe(`1${NBSP}234${NBSP}567`);
    expect(new Set(rendered)).toEqual(new Set([`1${NBSP}234${NBSP}567`]));
  });

  it('waits for the server default when the user has none', async () => {
    const health = held();
    mockApi({ '/api/v1/auth/me': { body: authLocal }, '/api/v1/health': health.answer });
    renderGate();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('probe')).toBeNull();

    health.send(healthDe);
    expect((await screen.findByTestId('probe')).textContent).toBe('1.234.567');
    // Shown once, in the right format: no en-GB first and no remount after.
    expect(new Set(rendered)).toEqual(new Set(['1.234.567']));
    expect(mounts).toBe(2);
  });

  it("doesn't wait for the server default when the user has their own", async () => {
    const health = held();
    mockApi({ '/api/v1/auth/me': { body: authLoggedIn }, '/api/v1/health': health.answer });
    renderGate();
    expect((await screen.findByTestId('probe')).textContent).toBe(`1${NBSP}234${NBSP}567`);
    health.send(healthDe);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mounts).toBe(2);
  });

  it('renders with en-GB when the server default could not be loaded', async () => {
    mockApi({ '/api/v1/auth/me': { body: authLocal }, '/api/v1/health': serverError });
    renderGate();
    expect((await screen.findByTestId('probe')).textContent).toBe('1,234,567');
  });

  it('renders with en-GB when /auth/me failed, so the error states can show', async () => {
    const health = held();
    mockApi({ '/api/v1/auth/me': serverError, '/api/v1/health': health.answer });
    renderGate();
    expect((await screen.findByTestId('probe')).textContent).toBe('1,234,567');
  });

  it('remounts the children once when the format changes, not for the same format', async () => {
    mockApi({ '/api/v1/auth/me': { body: authLocal }, '/api/v1/health': { body: healthFixture } });
    const client = renderGate();
    expect((await screen.findByTestId('probe')).textContent).toBe('1,234,567');
    // One mount; StrictMode runs a new component's effects twice.
    expect(mounts).toBe(2);

    const withLocale = (numberLocale: string) => ({
      ...authLocal,
      user: { ...authLocal.user, numberLocale },
    });
    act(() => {
      client.setQueryData(AUTH_ME_KEY, withLocale('de-DE'));
    });
    await waitFor(() => {
      expect(screen.getByTestId('probe').textContent).toBe('1.234.567');
    });
    expect(mounts).toBe(4);

    act(() => {
      client.setQueryData(AUTH_ME_KEY, withLocale('de-DE'));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(mounts).toBe(4);
  });
});
