import { readStorage, writeStorage } from './storage';

// The hint to turn on icon uploads in the plugin (docs/design.md,
// "Placeholders and icons"). Item icons come only from the user's own client,
// and uploading is off by default, so many users see initials everywhere.
// One hint for the whole app, never one per card.

export const ICON_HINT_TEXT = 'Turn on Upload item icons in the plugin to see item icons.';

/** `localStorage` key: the hint was closed and never shows again in this browser. */
export const ICON_HINT_DISMISSED_KEY = 'iconHintDismissed';

let anyLoaded = false;
let anyFailed = false;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

/**
 * An item icon was shown (`loaded`) or fell back to its initials (`failed`:
 * a 404, or an image that can't be shown). Reported once per icon by `ItemIcon`.
 */
export function reportItemIcon(status: 'loaded' | 'failed'): void {
  if (status === 'loaded' && !anyLoaded) {
    anyLoaded = true;
    notify();
  } else if (status === 'failed' && !anyFailed) {
    anyFailed = true;
    notify();
  }
}

/**
 * Whether to show the hint: an item icon fell back to initials and none has
 * loaded since the app started, and the hint was never closed. Once any item
 * icon loads, uploading has been on, and an item new since then (not uploaded
 * yet) is no reason for the hint.
 */
export function iconHintWanted(): boolean {
  return anyFailed && !anyLoaded && readStorage(ICON_HINT_DISMISSED_KEY) === null;
}

export function dismissIconHint(): void {
  writeStorage(ICON_HINT_DISMISSED_KEY, '1');
  notify();
}

/** For `useSyncExternalStore`. */
export function subscribeIconHint(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Starts over, for tests. */
export function resetIconHint(): void {
  anyLoaded = false;
  anyFailed = false;
  notify();
}
