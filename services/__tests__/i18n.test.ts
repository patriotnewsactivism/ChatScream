import { describe, expect, it } from 'vitest';
import {
  t,
  isLocaleComplete,
  STRING_KEYS,
  SUPPORTED_LOCALES,
  DEFAULT_LOCALE,
} from '../i18n';

describe('i18n', () => {
  it('English is the only complete locale and is the default', () => {
    expect(DEFAULT_LOCALE).toBe('en');
    expect(SUPPORTED_LOCALES).toEqual([
      { code: 'en', label: 'English', nativeLabel: 'English', complete: true },
    ]);
    expect(isLocaleComplete('en')).toBe(true);
  });

  it('every key resolves to a non-empty English string', () => {
    for (const key of STRING_KEYS) {
      const value = t(key, 'en');
      expect(value).not.toBe(key);
      expect(value.length).toBeGreaterThan(0);
    }
  });

  it('unknown keys fall back to the key itself, never blank', () => {
    expect(t('does.not.exist')).toBe('does.not.exist');
  });

  it('onboarding and account strings exist for the new pages', () => {
    expect(t('onboarding.title')).toBe('Your first broadcast');
    expect(t('account.mfa')).toBe('Two-factor authentication');
    expect(t('subscription.quota')).toBe('Usage this period');
    expect(t('privacy.delete')).toBe('Delete my account');
  });
});
