import { CheckIcon } from 'lucide-react';
import type { ReactNode } from 'react';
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
  return (
    <div role="radiogroup" aria-label={label} className={cn('grid gap-2 desk:gap-2.5', className)}>
      {options.map((item) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={selected}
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
