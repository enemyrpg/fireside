import { CheckIcon } from 'lucide-react';
import { useRef, type KeyboardEvent, type ReactNode } from 'react';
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
 * Keyboard as a native radio group (WAI-ARIA radio group pattern): one tab
 * stop, the chosen option; the arrow keys move to the next or previous option
 * and choose it, wrapping at the ends; Home and End go to the first and last.
 */
export function OptionCards<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  /** Accessible name of the radiogroup. */
  label: string;
  options: readonly OptionCard<T>[];
  value: T;
  onChange: (id: T) => void;
  /** Grid columns, e.g. three in a row on mobile. */
  className?: string;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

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
    buttons.current[next]?.focus();
    onChange(option.id);
  }

  return (
    <div role="radiogroup" aria-label={label} className={cn('grid gap-2 desk:gap-2.5', className)}>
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
            // If no option is chosen, the first one is the tab stop.
            tabIndex={selected || (index === 0 && !options.some((o) => o.id === value)) ? 0 : -1}
            onKeyDown={(event) => {
              onKeyDown(event, index);
            }}
            onClick={() => {
              onChange(item.id);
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
