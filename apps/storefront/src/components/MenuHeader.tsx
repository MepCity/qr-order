'use client';
import type { RefObject } from 'react';
import { ShoppingBag } from 'lucide-react';
import type { GuestTheme } from '@qr/guest-theme';
import styles from '@qr/guest-theme/MenuHeader.module.css';
import type { I18n } from '../i18n';
import { primaryLanguage } from '../i18n/locale';
import { upperName } from '../i18n/uppercase';
import type { MenuData } from '../types';

function Wordmark({ logo }: { logo: NonNullable<GuestTheme['wordmark']> }) {
  return (
    <span className={styles.brand} aria-label={logo.accessibleName} role="img">
      <svg
        viewBox="0 0 56 56"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M6 31a22 22 0 1 1 44 0M10 35a21 21 0 0 0 36 0M13 40h30" />
        <path d="M13 25h26c-1 9-5 13-13 13s-12-5-13-13Zm26 1c9-2 8 7-3 8" />
        <path d="M20 21c4-3-3-5 1-9m5 9c5-5-4-6 1-12m5 12c4-3-3-5 1-9" />
        <path d="M7 18l7 3M10 13l5 5m-1-9 3 6m31 3-8 3m5-8-6 5m2-9-4 6" strokeWidth="1.2" />
      </svg>
      <span aria-hidden="true">
        <b>{logo.name}</b>
        <small>{logo.subtitle}</small>
      </span>
    </span>
  );
}

/**
 * The branch's languages, each named in itself. A native select keeps it one control for any
 * number of languages, with the platform's own picker on phones; only the short code shows.
 */
function LanguageSwitch({
  data,
  i18n,
  switching,
  onChange,
}: {
  data: MenuData;
  i18n: I18n;
  switching: string | undefined;
  onChange: (locale: string) => void;
}) {
  if (data.locales.length < 2) return null;
  const current = data.locale;
  const twins = data.locales.filter((l) => primaryLanguage(l) === primaryLanguage(current));
  const code = (twins.length > 1 ? current : primaryLanguage(current)).toUpperCase();
  return (
    <label className={styles.language} data-busy={switching ? '' : undefined}>
      <span aria-hidden="true">{code}</span>
      <select
        data-testid="language"
        aria-label={i18n.t('language.label')}
        value={switching ?? current}
        aria-busy={switching ? true : undefined}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {data.locales.map((locale) => (
          // Intl.DisplayNames words can differ between Node and the browser.
          <option key={locale} value={locale} lang={locale} suppressHydrationWarning>
            {i18n.languageName(locale)}
          </option>
        ))}
      </select>
    </label>
  );
}

export interface MenuHeaderProps {
  headerRef: RefObject<HTMLElement | null>;
  scrolled: boolean;
  theme: GuestTheme;
  data: MenuData;
  i18n: I18n;
  switching: string | undefined;
  count: number;
  onLocaleChange: (locale: string) => void;
  onCart: () => void;
}

export default function MenuHeader({
  headerRef,
  scrolled,
  theme,
  data,
  i18n,
  switching,
  count,
  onLocaleChange,
  onCart,
}: MenuHeaderProps) {
  const { t } = i18n;
  const title = theme.title ? i18n.pick(theme.title) : { text: t('menu.title'), lang: i18n.ui };
  return (
    <header
      className={scrolled ? `${styles.header} ${styles.headerScrolled}` : styles.header}
      ref={headerRef}
      data-scrolled={scrolled ? '' : undefined}
    >
      <h1 className={styles.sr} lang={title.lang}>
        {title.text}
      </h1>
      <div className={styles.brandWrap}>
        {theme.wordmark ? (
          <Wordmark logo={theme.wordmark} />
        ) : (
          <strong className={styles.venueName} lang={data.defaultLocale}>
            <span className={styles.sr}>{data.venue}</span>
            <span aria-hidden="true">
              {upperName(data.venue, data.defaultLocale, theme.latinWords)}
            </span>
          </strong>
        )}
      </div>
      <div className={styles.pointWrap}>
        <span className={styles.point} data-testid="point" lang={i18n.locale}>
          {upperName(data.point, i18n.locale, theme.latinWords)}
        </span>
        {data.mode === 'DEMO' && <small className={styles.demoTag}>{t('menu.demo')}</small>}
      </div>
      <div className={styles.headerActions}>
        <button
          type="button"
          data-testid="open-cart"
          className={styles.cartBtn}
          onClick={onCart}
          aria-label={t('menu.openBag', { count })}
        >
          <ShoppingBag aria-hidden="true" size={17} />
          <span aria-hidden="true">{i18n.number(count)}</span>
        </button>
        <LanguageSwitch data={data} i18n={i18n} switching={switching} onChange={onLocaleChange} />
      </div>
    </header>
  );
}
