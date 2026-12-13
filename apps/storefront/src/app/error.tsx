'use client';
import { useEffect, useState } from 'react';
import StaticNotice, { everyLanguage } from '../components/StaticNotice';
import { UI_LOCALES, resolveUi, translate } from '../i18n/messages';

export default function ErrorPage({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  // The document language is the guest's (layout, Storefront); read after mount, so the server
  // and the first client render agree.
  const [primary, setPrimary] = useState(UI_LOCALES[0] ?? 'en');
  useEffect(() => {
    const lang = document.documentElement.lang;
    if (lang) setPrimary(resolveUi(lang));
  }, []);
  return (
    <StaticNotice page="error" testId="page-error" primary={primary}>
      <button type="button" onClick={reset}>
        {everyLanguage(primary, (locale) => translate(locale, 'action.retry'))}
      </button>
    </StaticNotice>
  );
}
