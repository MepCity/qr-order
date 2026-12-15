import { QrCode } from 'lucide-react';
import type { ReactNode } from 'react';
import { UI_LOCALES, translate } from '../i18n/messages';

type Page = 'landing' | 'notFound' | 'error';

/**
 * A page that belongs to no service point (entry, not found, error): no branch language is known,
 * so it speaks every shipped catalog. The guest's likely language (`primary`) gets the heading and
 * the full text, every other catalog a one-line summary, each marked with its own `lang`.
 */
export default function StaticNotice({
  page,
  primary,
  testId,
  children,
}: {
  page: Page;
  primary: string;
  testId: string;
  children?: ReactNode;
}) {
  const others = UI_LOCALES.filter((locale) => locale !== primary);
  return (
    <main className="pointState" data-testid={testId}>
      <QrCode size={40} aria-hidden="true" />
      <h1 lang={primary}>{translate(primary, `page.${page}.title`)}</h1>
      <p lang={primary}>{translate(primary, `page.${page}.body`)}</p>
      {others.map((locale) => (
        <p key={locale} lang={locale} className="pointStateSummary">
          {translate(locale, `page.${page}.summary`)}
        </p>
      ))}
      {children}
    </main>
  );
}

/** One short text in every shipped catalog, the likely language first: `Menü · Menu`. */
export function everyLanguage(primary: string, text: (locale: string) => string): string {
  return [primary, ...UI_LOCALES.filter((locale) => locale !== primary)].map(text).join(' · ');
}
