// Plain constants, no Zod: the dashboard imports them, and its build must not
// contain Zod. The schema is `numberLocaleSchema` in `schemas/common.ts`.

/**
 * Number formats a user can choose, as BCP 47 tags for `Intl.NumberFormat`.
 * The dashboard labels each one by an example (`1,234,567.8`,
 * `1.234.567,8`, `1 234 567,8`), not by its language. Dates are not affected.
 */
export const NUMBER_LOCALES = ['en-GB', 'de-DE', 'nb-NO'] as const;

export type NumberLocale = (typeof NUMBER_LOCALES)[number];

/** Used when neither the user nor `LOCALE` in .env picks one. */
export const DEFAULT_NUMBER_LOCALE: NumberLocale = 'en-GB';

export function isNumberLocale(value: unknown): value is NumberLocale {
  return typeof value === 'string' && (NUMBER_LOCALES as readonly string[]).includes(value);
}
