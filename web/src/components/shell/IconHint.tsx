import { useEffect, useRef, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import {
  dismissIconHint,
  ICON_HINT_TEXT,
  iconHintWanted,
  subscribeIconHint,
} from '@/lib/icon-hint';

/** Toaster of hints that stay until closed, above the tab bar on a phone (`HintToaster`). */
export const HINT_TOASTER_ID = 'hints';

/**
 * The one hint to turn on icon uploads (`lib/icon-hint.ts`): shown once,
 * where it covers no navigation, until it is closed. Closing it is
 * remembered in this browser. Rendered once, in the shell.
 */
export function IconHint() {
  const wanted = useSyncExternalStore(subscribeIconHint, iconHintWanted, () => false);
  // At most once per tab, also if the toast leaves without being closed.
  const shown = useRef(false);
  useEffect(() => {
    if (!wanted || shown.current) return;
    shown.current = true;
    toast(ICON_HINT_TEXT, {
      id: 'icon-hint',
      toasterId: HINT_TOASTER_ID,
      duration: Infinity,
      closeButton: true,
      onDismiss: dismissIconHint,
    });
  }, [wanted]);
  return null;
}
