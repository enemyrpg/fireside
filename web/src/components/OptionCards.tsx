import { CheckIcon } from 'lucide-react';
import { useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface OptionCard<T extends string> {
  id: T;
  label: ReactNode;
  /** The small line under the label. */
  note: ReactNode;
  /** Shown above the label, e.g. a theme's colour preview. */
  preview?: ReactNode;
}

/**
 * A choice of one as a row of cards (Settings → Profile): `--raised` cards,
 * the chosen one with an `--accent` border, `--accent-wash` and a check. Used
 * by the theme picker and the number format picker (docs/design.md, "Settings").
 *
 * Keyboard as a radio group (WAI-ARIA radio group pattern): one tab stop, the
 * chosen option. The arrow keys move to the next or previous option, wrapping
 * at the ends; Home and End go to the first and last. Space, Enter or a click
 * chooses the focused option. What an arrow key does depends on `activation`:
 *
 * - `automatic` (default, like native radios; the theme picker): it moves and
 *   chooses. If `onChange` refuses (returns `false`), focus stays where it was,
 *   so it never rests on an option that isn't chosen.
 * - `manual` (the number format, where each choice is saved and renders the
 *   whole app again): it only moves focus, and the tab stop follows it while
 *   focus is in the group; once focus leaves, the chosen option is the tab
 *   stop again. Nothing is chosen until Space, Enter or a click.
 */
export function OptionCards<T extends string>({
  label,
  options,
  value,
  onChange,
  activation = 'automatic',
  className,
}: {
  /** Accessible name of the radiogroup. */
  label: string;
  options: readonly OptionCard<T>[];
  value: T;
  /**
   * Called to choose an option. Return `false` to refuse (e.g. while an earlier
   * choice is saved); any other result accepts, so a setter can be passed as is.
   */
  onChange: (id: T) => unknown;
  activation?: 'automatic' | 'manual';
  /** Grid columns, e.g. three in a row on mobile. */
  className?: string;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  /** Manual activation: the option focused by the arrow keys, while focus is in the group. */
  const [focused, setFocused] = useState<number | null>(null);
  const chosen = options.findIndex((option) => option.id === value);
  // The tab stop: the focused option (manual), else the chosen one, else the first.
  const tabStop = focused ?? (chosen === -1 ? 0 : chosen);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = options.length - 1;
    const next = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowDown: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      ArrowUp: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    }[event.key];
    const option = next === undefined ? undefined : options[next];
    if (next === undefined || option === undefined) return;
    event.preventDefault();
    if (activation === 'manual') {
      setFocused(next);
    } else if (onChange(option.id) === false) {
      return;
    }
    buttons.current[next]?.focus();
  }

  function onBlur(event: FocusEvent<HTMLDivElement>) {
    // Focus left the group (not to another option): the chosen option is the tab stop again.
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null);
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      onBlur={onBlur}
      className={cn('grid gap-2 desk:gap-2.5', className)}
    >
      {options.map((item, index) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={index === tabStop ? 0 : -1}
            onKeyDown={(event) => {
              onKeyDown(event, index);
            }}
            onClick={() => {
              onChange(item.id);
            }}
            onFocus={() => {
              // A click or Tab onto an option in manual mode: the tab stop is where focus is.
              if (activation === 'manual') setFocused(index);
            }}
            className={cn(
              'flex min-w-0 flex-col gap-2.5 rounded-[10px] border border-border bg-raised p-2.5 text-left hover:border-border-strong desk:p-3',
              selected && 'border-accent bg-accent-wash hover:border-accent',
            )}
          >
            {item.preview}
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={cn('truncate', selected && 'font-semibold')}>{item.label}</span>
              <CheckIcon
                aria-hidden="true"
                className={cn(
                  'ml-auto size-4 flex-none text-accent-text',
                  !selected && 'invisible',
                )}
              />
            </span>
            <span className="-mt-2 truncate text-xs text-text-3">{item.note}</span>
          </button>
        );
      })}
    </div>
  );
}
