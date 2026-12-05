/**
 * i18n — translation-ready interface strings (Assembly Bible item 25).
 *
 * English is the only complete locale. Other locales are NOT shipped with
 * machine-translated copy: `t()` falls back to the English string for any
 * missing key, and the locale switcher only offers locales that have a
 * complete, human-reviewed table. Adding a locale means adding its table
 * here and listing it in SUPPORTED_LOCALES — never auto-translating at
 * runtime or at build time.
 *
 * Keys are namespaced (`onboarding.*`, `account.*`, ...) so translators
 * (and the Docs page) can work on one area at a time.
 */

export type LocaleCode = 'en';

export interface LocaleInfo {
  code: LocaleCode;
  label: string;
  /** Human-readable name in the language itself. */
  nativeLabel: string;
  /** True only when every key in STRINGS has a reviewed translation. */
  complete: boolean;
}

export const SUPPORTED_LOCALES: LocaleInfo[] = [
  { code: 'en', label: 'English', nativeLabel: 'English', complete: true },
];

/** The default locale. All UI strings fall back to it. */
export const DEFAULT_LOCALE: LocaleCode = 'en';

const EN: Record<string, string> = {
  // onboarding
  'onboarding.title': 'Your first broadcast',
  'onboarding.skip': 'Skip tour',
  'onboarding.next': 'Next',
  'onboarding.back': 'Back',
  'onboarding.finish': 'Start streaming',
  'onboarding.resume': 'Resume tour',
  'onboarding.step.camera': 'Turn on your camera',
  'onboarding.step.camera.body':
    'Tap Camera in the quick controls. Your feed appears on the program canvas.',
  'onboarding.step.scene': 'Pick a scene',
  'onboarding.step.scene.body':
    'Scenes are your layouts. Start with one camera, then add screen share or a guest.',
  'onboarding.step.destinations': 'Add a destination',
  'onboarding.step.destinations.body':
    'Connect YouTube, Twitch or Facebook from the Destinations tab before you go live.',
  'onboarding.step.golive': 'Go live',
  'onboarding.step.golive.body':
    'Press GO LIVE when you are ready. Space starts and stops the broadcast too.',

  // account
  'account.title': 'Account',
  'account.passwordRecovery': 'Password recovery',
  'account.passwordRecovery.body':
    'We will email you a link to reset your password. The link expires after one hour.',
  'account.sessions': 'Sessions',
  'account.sessions.body': 'Devices and browsers signed in to this account.',
  'account.mfa': 'Two-factor authentication',
  'account.mfa.body':
    'Add a second step to sign-in with an authenticator app (TOTP).',

  // subscription
  'subscription.title': 'Subscription',
  'subscription.currentPlan': 'Current plan',
  'subscription.upgrade': 'Upgrade',
  'subscription.cancel': 'Cancel subscription',
  'subscription.manage': 'Manage billing',
  'subscription.invoices': 'Invoices',
  'subscription.quota': 'Usage this period',

  // team
  'team.title': 'Team access',
  'team.invite': 'Invite a team member',

  // support
  'support.title': 'Support',
  'support.diagnostics': 'Diagnostics',
  'support.request': 'Request support',

  // privacy
  'privacy.title': 'Privacy',
  'privacy.export': 'Export my data',
  'privacy.delete': 'Delete my account',

  // docs
  'docs.title': 'Documentation',
  'docs.tutorials': 'Tutorials',
  'docs.troubleshooting': 'Troubleshooting',
  'docs.api': 'Developer API',

  // generic
  'common.loading': 'Loading…',
  'common.save': 'Save',
  'common.cancel': 'Cancel',
  'common.delete': 'Delete',
  'common.confirm': 'Confirm',
  'common.error': 'Something went wrong. Please try again.',
};

/** All locale tables. Only `en` is complete today. */
export const STRINGS: Record<LocaleCode, Record<string, string>> = { en: EN };

/** The set of keys a complete locale must translate. */
export const STRING_KEYS = Object.keys(EN);

/**
 * Look up a UI string. Falls back to English, then to the key itself, so a
 * missing translation never renders blank.
 */
export const t = (key: string, locale: LocaleCode = DEFAULT_LOCALE): string =>
  STRINGS[locale]?.[key] ?? STRINGS[DEFAULT_LOCALE][key] ?? key;

/** True when `locale` has a reviewed translation for every key. */
export const isLocaleComplete = (locale: LocaleCode): boolean =>
  STRING_KEYS.every((key) => Boolean(STRINGS[locale]?.[key]));

/** The locale stored for this browser (localStorage), or the default. */
export const getStoredLocale = (): LocaleCode => {
  try {
    const stored = window.localStorage.getItem('chatscream.locale');
    if (stored === 'en') return 'en';
  } catch {
    // storage unavailable (private mode, etc.) — default locale
  }
  return DEFAULT_LOCALE;
};

export const setStoredLocale = (locale: LocaleCode): void => {
  try {
    window.localStorage.setItem('chatscream.locale', locale);
  } catch {
    // storage unavailable — locale applies for this session only
  }
};
