import { cleanup, configure } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { resetServerStatus } from '@/api/server-status';
import { resetScrollKeys } from '@/routing/scroll-key';

// `find…` and `waitFor` give up after 1 s by default, which a busy CI runner can
// exceed. They return as soon as the element is there, so this doesn't slow down
// passing tests. It stays under Vitest's 5 s test timeout, so a query that never
// matches still fails with Testing Library's message (what is in the DOM), not
// a bare "Test timed out".
configure({ asyncUtilTimeout: 3_000 });

// Tests get the mobile layout unless they ask for another (`stubDesktop`).
// Always replaced: jsdom's own `matchMedia` answers for its 1024 px wide window,
// which is the PC layout.
Object.defineProperty(window, 'matchMedia', {
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }),
  writable: true,
  configurable: true,
});

// jsdom lacks this browser API, which Radix uses.
if (!('ResizeObserver' in window)) {
  Object.defineProperty(window, 'ResizeObserver', {
    value: class {
      observe = () => undefined;
      unobserve = () => undefined;
      disconnect = () => undefined;
    },
    // A test can put its own in, to say when a size changed.
    writable: true,
    configurable: true,
  });
}

// jsdom doesn't scroll: a window that only remembers where it was scrolled to,
// for `ScrollRestoration` and the tests of it (`window.scrollTo(0, 400)`).
let scrollY = 0;
Object.defineProperty(window, 'scrollY', { get: () => scrollY, configurable: true });
Object.defineProperty(window, 'pageYOffset', { get: () => scrollY, configurable: true });
Object.defineProperty(window, 'scrollTo', {
  value: (xOrOptions?: number | ScrollToOptions, y?: number) => {
    scrollY = typeof xOrOptions === 'object' ? (xOrOptions.top ?? scrollY) : (y ?? scrollY);
  },
  configurable: true,
  writable: true,
});

// Radix Select uses pointer capture and scrolls the chosen option into view;
// a toast takes pointer capture when pressed (to be swiped away).
for (const name of [
  'hasPointerCapture',
  'setPointerCapture',
  'releasePointerCapture',
  'scrollIntoView',
] as const) {
  if (!(name in Element.prototype)) {
    Object.defineProperty(Element.prototype, name, { value: () => false });
  }
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  resetServerStatus();
  resetScrollKeys();
  sessionStorage.clear();
  window.scrollTo(0, 0);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
