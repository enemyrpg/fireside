import { describe, expect, it } from 'vitest';
import { DEFAULT_NUMBER_LOCALE, isNumberLocale, NUMBER_LOCALES } from './number-locale.js';
import { numberLocaleSchema } from './schemas/common.js';

describe('number locales', () => {
  it('are en-GB, de-DE and nb-NO, with en-GB as the default', () => {
    expect(NUMBER_LOCALES).toEqual(['en-GB', 'de-DE', 'nb-NO']);
    expect(DEFAULT_NUMBER_LOCALE).toBe('en-GB');
  });

  it.each(NUMBER_LOCALES)('accepts %s', (locale) => {
    expect(numberLocaleSchema.safeParse(locale).success).toBe(true);
    expect(isNumberLocale(locale)).toBe(true);
  });

  // The stored and sent form is exact: only LOCALE in .env is matched without case.
  it.each(['xx', 'en_GB', 'nb-no', 'EN-GB', 'en', '', ' en-GB'])('rejects %j', (value) => {
    expect(numberLocaleSchema.safeParse(value).success).toBe(false);
    expect(isNumberLocale(value)).toBe(false);
  });

  it.each([null, undefined, 1, {}])('is not %j', (value) => {
    expect(isNumberLocale(value)).toBe(false);
  });
});
