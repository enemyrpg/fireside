import { NUMBER_LOCALES, type NumberLocale } from '@fireside/shared';
import { useEffect, useRef } from 'react';
import { useAuthMe, useUpdateProfile } from '@/api/auth';
import { useHealth } from '@/api/hooks';
import { formErrorMessage } from '@/api/users';
import { Card, CardHeader } from '@/components/Card';
import { OptionCards } from '@/components/OptionCards';
import { effectiveNumberLocale, formatNumberExample } from '@/format';

/** The thousands separator and the decimal mark of each format, in words rather than by language. */
const NOTES: Record<NumberLocale, string> = {
  'en-GB': 'Comma and point',
  'de-DE': 'Point and comma',
  'nb-NO': 'Space and comma',
};

const SERVER_DEFAULT = 'server';
type Choice = NumberLocale | typeof SERVER_DEFAULT;

/**
 * Set after a saved change of the format in use, which renders the whole app
 * again (`NumberLocaleGate`): the new card then takes focus back to the chosen
 * option instead of leaving it on `<body>`. Used once. Never set when the
 * format in use stays the same (nothing renders again, so nothing would clear it).
 */
let focusChosenOnMount = false;

/** Settings → Profile: the user's own number format, or the server default. */
export function NumberFormatCard() {
  const me = useAuthMe().data;
  const serverDefault = useHealth().data?.numberLocale;
  const own = me?.user?.numberLocale ?? null;
  const update = useUpdateProfile({
    onSaved: (saved) => {
      const inUse = effectiveNumberLocale(own, serverDefault);
      if (effectiveNumberLocale(saved, serverDefault) !== inUse) focusChosenOnMount = true;
    },
  });
  const group = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!focusChosenOnMount) return;
    focusChosenOnMount = false;
    group.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, []);

  const value: Choice = own ?? SERVER_DEFAULT;
  const error = formErrorMessage(update.error, "Couldn't save the number format. Try again.");

  return (
    <Card>
      <CardHeader title="Number format" />
      <div ref={group}>
        <OptionCards<Choice>
          label="Number format"
          value={value}
          // Each choice is saved and renders the whole app again: the arrow
          // keys only move focus, Space, Enter or a click chooses.
          activation="manual"
          onChange={(choice) => {
            // One save at a time.
            if (update.isPending) return false;
            if (choice !== value) update.mutate(choice === SERVER_DEFAULT ? null : choice);
            return true;
          }}
          className="grid-cols-2 desk:grid-cols-4"
          options={[
            {
              id: SERVER_DEFAULT,
              label: 'Server default',
              note: formatNumberExample(effectiveNumberLocale(null, serverDefault)),
            },
            ...NUMBER_LOCALES.map((locale) => ({
              id: locale,
              label: formatNumberExample(locale),
              note: NOTES[locale],
            })),
          ]}
        />
      </div>
      {error !== undefined && (
        <p role="alert" className="mt-2 mb-0 text-xs text-down">
          {error}
        </p>
      )}
      <p className="mt-2 mb-0 text-xs text-text-3">
        How numbers look on every page. Dates and times are not affected.
      </p>
    </Card>
  );
}
