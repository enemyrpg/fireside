import { Fragment, useLayoutEffect, useState, type ReactNode } from 'react';
import { useAuthMe } from '@/api/auth';
import { useHealth } from '@/api/hooks';
import { effectiveNumberLocale, setNumberLocale } from '@/format';

/**
 * Sets the number format before anything below it renders, and renders it
 * again from scratch when the format changes, so no number keeps the old one.
 *
 * Nothing is rendered until the format is known: while `/auth/me` loads, and,
 * when the user has no format of their own, while `/health` loads. Otherwise
 * the first numbers would show in en-GB and change a moment later. If either
 * request failed (or `/health` failed once), it renders with what it has, so
 * the app's error states and the "server down" banner show.
 * It only waits before its first render: a later refetch (a failed `/health`
 * is fetched again when the shell mounts) never takes the app away again.
 * Like `SessionGate`, it shows nothing while it waits: the page background.
 */
export function NumberLocaleGate({ children }: { children: ReactNode }) {
  const me = useAuthMe();
  // Asked here too, so it loads at the same time as `/auth/me`.
  const health = useHealth();
  const own = me.data?.user?.numberLocale;
  const locale = effectiveNumberLocale(own, health.data?.numberLocale);

  const [started, setStarted] = useState(false);
  /** The locale the children were last rendered with. */
  const [rendered, setRendered] = useState(locale);
  /** Where to scroll back to after a change of format; a new object each time. */
  const [restore, setRestore] = useState<{ y: number } | null>(null);

  // A failed try of `/health` (server unreachable: retried) ends the wait at
  // once, so the "Can't reach the server" banner shows.
  const healthLoading = health.isPending && health.failureCount === 0;
  const waiting = !started && (me.isPending || (!me.isError && own == null && healthLoading));
  // State from earlier renders, updated during render as React recommends
  // (react.dev, "Storing information from previous renders").
  if (!waiting && !started) {
    setStarted(true);
    setRendered(locale);
  } else if (started && locale !== rendered) {
    setRendered(locale);
    // The remount below briefly empties the page, and ScrollRestoration
    // restores its own idea of the position on mount: keep the user's place.
    setRestore({ y: window.scrollY });
  }

  // Runs after the children's layout effects (ScrollRestoration's included),
  // before the browser paints.
  useLayoutEffect(() => {
    if (restore !== null) window.scrollTo(0, restore.y);
  }, [restore]);

  if (waiting) return null;
  // Set during render, not in an effect: the children format numbers in this
  // same render, so it must already be set. Safe because it's idempotent (the
  // same locale changes nothing, and StrictMode's second render sets the same
  // value) and the value comes only from the query data this render reads.
  setNumberLocale(locale);
  return <Fragment key={locale}>{children}</Fragment>;
}
