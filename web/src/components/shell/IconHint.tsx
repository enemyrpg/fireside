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

const TOAST_ID = 'icon-hint';

/**
 * How long a missing icon must stand alone before the hint shows. Icons settle
 * in any order: one quick 404 (an item not uploaded yet) can come before the
 * page's other icons have loaded, and those show that uploading is on.
 */
export const ICON_HINT_SETTLE_MS = 1500;

/**
 * The one hint to turn on icon uploads (`lib/icon-hint.ts`): shown once,
 * where it covers no navigation, until it is closed. Closing it is
 * remembered in this browser. Should an item icon load after all, the hint
 * is taken back (not remembered as closed). Rendered once, in the shell.
 */
export function IconHint() {
  const wanted = useSyncExternalStore(subscribeIconHint, iconHintWanted, () => false);
  // At most once per tab, also if the toast leaves without being closed.
  const shown = useRef(false);
  // Taking it back also calls `onDismiss`: only the user's close is remembered.
  const retracting = useRef(false);
  useEffect(() => {
    if (!wanted) {
      if (shown.current) {
        retracting.current = true;
        toast.dismiss(TOAST_ID);
      }
      return;
    }
    if (shown.current) return;
    const timer = setTimeout(() => {
      if (!iconHintWanted()) return;
      shown.current = true;
      toast(ICON_HINT_TEXT, {
        id: TOAST_ID,
        toasterId: HINT_TOASTER_ID,
        duration: Infinity,
        closeButton: true,
        onDismiss: () => {
          if (!retracting.current) dismissIconHint();
        },
      });
    }, ICON_HINT_SETTLE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [wanted]);
  return null;
}
