/**
 * LocaleSwitcher — translation-ready interface, honest locales (item 25).
 *
 * English is the only complete locale. The switcher only offers locales
 * with a complete, human-reviewed string table (services/i18n.ts); there
 * is no machine-translated copy shipped as a "locale". When a second
 * locale is completed it appears here automatically.
 */
import React, { useState } from 'react';
import { Globe } from 'lucide-react';
import { getStoredLocale, setStoredLocale, SUPPORTED_LOCALES, type LocaleCode } from '../services/i18n';

const LocaleSwitcher: React.FC = () => {
  const [locale, setLocale] = useState<LocaleCode>(() => getStoredLocale());

  return (
    <label className="inline-flex items-center gap-2 text-sm text-gray-400">
      <Globe size={16} aria-hidden="true" />
      <span className="sr-only">Interface language</span>
      <select
        value={locale}
        onChange={(e) => {
          const next = e.target.value as LocaleCode;
          setLocale(next);
          setStoredLocale(next);
        }}
        aria-label="Interface language"
        className="bg-dark-950 border border-gray-700 rounded-lg px-2 py-1.5 text-sm text-white"
      >
        {SUPPORTED_LOCALES.filter((info) => info.complete).map((info) => (
          <option key={info.code} value={info.code}>
            {info.nativeLabel}
          </option>
        ))}
      </select>
      <span className="text-xs text-gray-600">more languages coming</span>
    </label>
  );
};

export default LocaleSwitcher;
