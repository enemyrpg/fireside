import { afterEach, describe, expect, it } from 'vitest';
import {
  dismissIconHint,
  ICON_HINT_DISMISSED_KEY,
  iconHintWanted,
  reportItemIcon,
  resetIconHint,
} from './icon-hint';

afterEach(() => {
  resetIconHint();
  localStorage.clear();
});

describe('the icon hint', () => {
  it('is not wanted before any item icon has been tried', () => {
    expect(iconHintWanted()).toBe(false);
  });

  it('is wanted once an item icon falls back to initials and none has loaded', () => {
    reportItemIcon('failed');
    expect(iconHintWanted()).toBe(true);
  });

  it('is not wanted once any item icon has loaded: uploading has been on', () => {
    reportItemIcon('loaded');
    reportItemIcon('failed');
    expect(iconHintWanted()).toBe(false);
    resetIconHint();
    reportItemIcon('failed');
    reportItemIcon('loaded');
    expect(iconHintWanted()).toBe(false);
  });

  it('never comes back in this browser once closed', () => {
    reportItemIcon('failed');
    dismissIconHint();
    expect(localStorage.getItem(ICON_HINT_DISMISSED_KEY)).toBe('1');
    expect(iconHintWanted()).toBe(false);
    resetIconHint();
    reportItemIcon('failed');
    expect(iconHintWanted()).toBe(false);
  });
});
