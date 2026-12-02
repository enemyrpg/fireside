import { OptionCards } from '@/components/OptionCards';
import { THEMES } from '@/theme/themes';
import { useTheme } from '@/theme/useTheme';

/**
 * The theme picker: a card per theme with a small preview in the theme's own
 * colours (`data-theme` on the preview), the only place to choose a theme since
 * v2. Three in a row on mobile.
 */
export function ThemeList() {
  const [theme, setTheme] = useTheme();
  return (
    <OptionCards
      label="Theme"
      value={theme}
      onChange={setTheme}
      className="grid-cols-3 desk:grid-cols-[repeat(auto-fit,minmax(min(150px,100%),1fr))]"
      options={THEMES.map((item) => ({
        id: item.id,
        label: item.label,
        note: item.note,
        preview: (
          <span
            aria-hidden="true"
            data-theme={item.id}
            className="flex h-11 gap-1 rounded-[7px] border border-border-strong bg-page p-1.5 desk:h-[54px] desk:gap-[5px] desk:p-2"
          >
            <span className="flex-1 rounded bg-card" />
            <span className="h-[70%] w-2.5 self-end rounded-[3px] bg-accent desk:w-3.5" />
          </span>
        ),
      }))}
    />
  );
}
