import { z } from 'zod';

/**
 * Number formats a user can choose, as BCP 47 tags for `Intl.NumberFormat`.
 * The dashboard labels each one by an example (`1,234,567.8`,
 * `1.234.567,8`, `1 234 567,8`), not by its language. Dates are not affected.
 */
export const NUMBER_LOCALES = ['en-GB', 'de-DE', 'nb-NO'] as const;

export type NumberLocale = (typeof NUMBER_LOCALES)[number];

/** Used when neither the user nor `LOCALE` in .env picks one. */
export const DEFAULT_NUMBER_LOCALE: NumberLocale = 'en-GB';

/** Exact spelling only: case-insensitive matching is for `LOCALE` in .env. */
export const numberLocaleSchema = z.enum(NUMBER_LOCALES);

export function isNumberLocale(value: unknown): value is NumberLocale {
  return typeof value === 'string' && (NUMBER_LOCALES as readonly string[]).includes(value);
}
