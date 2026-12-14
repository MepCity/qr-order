'use client';
import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Globe2,
  ArrowRight,
  Coffee,
  CupSoda,
  CakeSlice,
  Utensils,
  MapPin,
  Plus,
  Search,
  ShoppingBag,
  X,
} from 'lucide-react';
import type { I18n } from '../i18n';
import { primaryLanguage } from '../i18n/locale';
import type { MenuData, Product } from '../types';
import { indexMenu, normalize } from './menuIndex';
import { requiresChoice } from './options';
import type { GuestTheme } from '@qr/guest-theme';
import CategoryIndex from './CategoryIndex';
import styles from '@qr/guest-theme/Menu.module.css';

interface MenuProps {
  data: MenuData;
  i18n: I18n;
  /** The locale being fetched for a language switch, while it is. */
  switching: string | undefined;
  switchFailed: boolean;
  /** The locale of the last completed switch, announced once in that language. */
  announced: string | undefined;
  onLocaleChange: (locale: string) => void;
  onSelect: (p: Product) => void;
  quantities: ReadonlyMap<string, number>;
  onQuickAdd: (p: Product) => void;
  count: number;
  totalMinor: number;
  onCart: () => void;
  serviceBar?: ReactNode;
}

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

/** The anchor of a category's section; category ids are slugs (SECTION_ID_PATTERN). */
const sectionId = (categoryId: string) => 'section-' + categoryId;

function Star() {
  return (
    <svg viewBox="0 0 32 32" className={styles.star} aria-hidden="true" fill="currentColor">
      <path d="M16 0Q17 15 32 16Q17 17 16 32Q15 17 0 16Q15 15 16 0Z" />
      <path d="M5 5Q16 14 27 5Q18 16 27 27Q16 18 5 27Q14 16 5 5Z" />
    </svg>
  );
}

/**
 * The branch's languages, each named in itself. A native select keeps it one control for any
 * number of languages, with the platform's own picker on phones; only the short code shows. It
 * stays enabled while a language loads: arrow keys commit every step on some platforms, so each
 * change is a new request and the latest wins (Storefront), and focus never leaves the control.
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
      <Globe2 aria-hidden="true" size={18} />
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

export default function Menu({
  data,
  i18n,
  switching,
  switchFailed,
  announced,
  onLocaleChange,
  onSelect,
  onQuickAdd,
  quantities,
  count,
  totalMinor,
  onCart,
  serviceBar,
}: MenuProps) {
  const { t, money: price } = i18n;
  const searchLabel = useId();
  const { theme, categories, select } = useMemo(() => indexMenu(data), [data]);
  const link = theme.link;
  const title = theme.title && i18n.pick(theme.title);
  const selection = theme.selection && i18n.pick(theme.selection);
  const linkLabel = link && i18n.pick(link.label);
  const orderedMenu = useMemo(() => ({ ...data, categories }), [data, categories]);
  const [query, setQuery] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const rail = useRef<HTMLDivElement>(null);
  const hero = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLElement>(null);
  const term = normalize(query);
  const { featured, sections } = useMemo(
    () => select(categoryId, term),
    [categoryId, term, select],
  );
  const shift = (direction: number) => {
    const row = rail.current;
    if (row) row.scrollBy({ left: direction * row.clientWidth * 0.75 });
  };
  const revealSections = () => {
    const offset = hero.current?.getBoundingClientRect().bottom;
    if (offset !== undefined && offset < 0) {
      window.scrollBy({ top: offset, behavior: 'instant' });
    }
  };
  function chooseCategory(id: string) {
    setQuery('');
    setCategoryId(id);
    const bar = rail.current;
    const tab = bar?.children[categories.findIndex((c) => c.id === id) + 1];
    if (bar && tab instanceof HTMLElement) {
      bar.scrollBy({
        left:
          tab.getBoundingClientRect().left -
          bar.getBoundingClientRect().left +
          (tab.clientWidth - bar.clientWidth) / 2,
      });
    }
    requestAnimationFrame(() => {
      const bottom = hero.current?.getBoundingClientRect().bottom;
      if (bottom !== undefined) window.scrollBy({ top: bottom, behavior: 'instant' });
    });
  }
  function productButton(product: Product, large = false) {
    const quantity = quantities.get(product.id);
    const src = theme.photoFor(product.id);
    return (
      <article key={product.id} className={large ? styles.pick : styles.item}>
        <button
          type="button"
          data-testid={'product-' + product.id}
          className={styles.detail}
          onClick={() => onSelect(product)}
          // Sold-out items stay focusable so their details can be read; ordering is disabled inside.
          data-unavailable={product.available ? undefined : ''}
          aria-description={product.available ? undefined : t('product.soldOut')}
          aria-haspopup="dialog"
          aria-label={t('product.details', { name: product.name })}
        >
          {src && (
            <span className={styles.photo}>
              <img src={src} loading={large ? 'eager' : 'lazy'} alt="" draggable={false} />
            </span>
          )}
          <span className={styles.details}>
            <span className={styles.productName} lang={i18n.locale}>
              {product.name}
            </span>
            <span className={styles.price}>{price(product.priceMinor)}</span>
          </span>
        </button>
        {product.available ? (
          <button
            type="button"
            data-testid={'quick-add-' + product.id}
            aria-label={t('product.quickAdd', { name: product.name })}
            onClick={() => onQuickAdd(product)}
            // A required option opens the product dialog instead of adding at once.
            aria-haspopup={requiresChoice(product) ? 'dialog' : undefined}
            data-active={quantity || undefined}
            aria-description={quantity ? t('product.inBag', { count: quantity }) : undefined}
            className={styles.plus}
          >
            {quantity}
            <Plus aria-hidden="true" size={20} strokeWidth={2} />
          </button>
        ) : (
          <span className={styles.sold}>{t('product.closed')}</span>
        )}
      </article>
    );
  }

  return (
    // Interface language on the container; content nodes carry the menu's own language.
    <div className={styles.menu} lang={i18n.ui}>
      <span className={styles.sr} role="status" data-testid="language-status">
        {announced ? t('language.changed', { language: i18n.languageName(announced) }) : ''}
      </span>
      <header className={styles.header} ref={top}>
        {theme.wordmark ? (
          <Wordmark logo={theme.wordmark} />
        ) : (
          <strong lang={data.defaultLocale}>{data.venue}</strong>
        )}
        <div className={styles.location}>
          <MapPin size={17} aria-hidden="true" />
          <span data-testid="point" lang={i18n.locale}>
            {data.point}
          </span>
          {data.mode === 'DEMO' && <small>{t('menu.demo')}</small>}
        </div>
        <div className={styles.actions}>
          <LanguageSwitch data={data} i18n={i18n} switching={switching} onChange={onLocaleChange} />
          <button
            type="button"
            data-testid="open-cart"
            className={styles.cart}
            onClick={onCart}
            aria-label={t('menu.openBag', { count })}
          >
            <ShoppingBag aria-hidden="true" size={18} />
            <span>{t('bag.title')}</span>
            <b>{i18n.number(count)}</b>
          </button>
        </div>
      </header>
      {switchFailed && (
        <p className={styles.notice} role="alert" data-testid="language-failed">
          {t('language.failed')}
        </p>
      )}
      <div className={styles.hero} ref={hero}>
        {theme.cover && <img alt="" src={theme.cover} fetchPriority="high" />}
        <div className={styles.copy}>
          <div className={styles.eyebrow} lang={data.defaultLocale}>
            {data.venue}
          </div>
          {title ? <h1 lang={title.lang}>{title.text}</h1> : <h1>{t('menu.title')}</h1>}
          {link && categories.some((c) => c.id === link.categoryId) && (
            <button
              className={styles.explore}
              type="button"
              onClick={() => chooseCategory(link.categoryId)}
            >
              <span lang={linkLabel?.lang}>{linkLabel?.text}</span> <ArrowRight size={17} />
            </button>
          )}
        </div>
      </div>
      {serviceBar}
      <div className={styles.toolbar}>
        <CategoryIndex
          data={orderedMenu}
          i18n={i18n}
          active={categoryId}
          onChoose={chooseCategory}
        />
        <div className={styles.search}>
          <span id={searchLabel} hidden>
            {t('menu.search')}
          </span>
          <Search aria-hidden="true" size={19} />
          <input
            ref={search}
            data-testid="search"
            type="search"
            // The typed query is in the menu's language; the name comes from the interface text.
            // The placeholder cannot carry its own language and is read in the input's.
            lang={i18n.locale}
            aria-labelledby={searchLabel}
            placeholder={t('menu.search')}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setCategoryId('');
              if (rail.current) rail.current.scrollLeft = 0;
              revealSections();
            }}
          />
          {query && (
            <button
              type="button"
              aria-label={t('menu.clearSearch')}
              onClick={() => {
                setQuery('');
                search.current?.focus();
                revealSections();
              }}
            >
              <X aria-hidden="true" size={17} />
            </button>
          )}
        </div>
        <nav className={styles.categories} aria-label={t('menu.categories')}>
          <button
            className={styles.prev}
            type="button"
            aria-label={t('menu.previousCategories')}
            onClick={() => shift(-1)}
          >
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <div className={styles.scroller} ref={rail}>
            {[{ id: '', name: t('menu.allCategories') }, ...categories].map((category) => (
              <button
                type="button"
                key={category.id}
                className={styles.tab}
                aria-pressed={categoryId === category.id}
                onClick={() => chooseCategory(category.id)}
              >
                {category.id === 'sicak-kahveler' && <Coffee size={17} aria-hidden />}
                {category.id === 'soguk-kahveler' && <CupSoda size={17} aria-hidden />}
                {category.id === 'tatlilar' && <CakeSlice size={17} aria-hidden />}
                {category.id === 'kahvalti' && <Utensils size={17} aria-hidden />}
                {category.id ? <span lang={i18n.locale}>{category.name}</span> : category.name}
              </button>
            ))}
          </div>
          <button
            className={styles.next}
            type="button"
            aria-label={t('menu.nextCategories')}
            onClick={() => shift(1)}
          >
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </nav>
      </div>
      <noscript>
        {/* Without scripts the tabs above cannot filter; every section is listed, these jump. */}
        <nav className={styles.anchors} aria-label={t('menu.categories')}>
          {categories.map((category) => (
            <a key={category.id} href={'#' + sectionId(category.id)} lang={i18n.locale}>
              {category.name}
            </a>
          ))}
        </nav>
      </noscript>
      <main className={styles.results}>
        {!!term && (
          <p className={styles.summary} role="status">
            {t('menu.results', { count: sections.reduce((n, s) => n + s.items.length, 0) })}
          </p>
        )}
        {featured.length > 0 && (
          <section>
            <h2 className={styles.heading}>
              <Star />
              {selection ? <span lang={selection.lang}>{selection.text}</span> : t('menu.picks')}
            </h2>
            <div className={styles.picks}>{featured.map((item) => productButton(item, true))}</div>
          </section>
        )}
        {sections.map(({ category, items }) => (
          <section key={category.id} id={sectionId(category.id)}>
            <h2 className={styles.heading} lang={i18n.locale}>
              {category.name}
            </h2>
            <div className={styles.list}>{items.map((item) => productButton(item))}</div>
          </section>
        ))}
        {!sections.length && !featured.length && (
          <div className={styles.empty}>
            <h2>{t('menu.empty')}</h2>
            <button
              type="button"
              onClick={() => {
                setCategoryId('');
                setQuery('');
                rail.current?.scrollTo({ left: 0 });
                revealSections();
              }}
            >
              {t('menu.showAll')}
            </button>
          </div>
        )}
      </main>
      <footer className={styles.end}>
        <span lang={data.defaultLocale}>{data.venue}</span>
        <button type="button" onClick={() => top.current?.scrollIntoView()}>
          <ArrowUp size={16} aria-hidden="true" />
          {t('menu.backToTop')}
        </button>
      </footer>
      {count > 0 && (
        <button type="button" className={styles.floating} data-testid="view-cart" onClick={onCart}>
          <b>{i18n.number(count)}</b>
          <span>{t('menu.viewBag')}</span>
          <strong>{price(totalMinor)}</strong>
        </button>
      )}
    </div>
  );
}
