'use client';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Search, X } from 'lucide-react';
import styles from '@qr/guest-theme/Menu.module.css';
import type { I18n } from '../i18n';
import { upperName, upperUi } from '../i18n/uppercase';
import type { MenuData, Product } from '../types';
import CartBar from './CartBar';
import CategoryIndex from './CategoryIndex';
import MenuHeader from './MenuHeader';
import MenuShowcase from './MenuShowcase';
import { indexMenu, normalize } from './menuIndex';
import ProductRow from './ProductRow';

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
  plainProducts: ReadonlySet<string>;
  onQuickAdd: (p: Product) => void;
  onQuickRemove: (p: Product) => void;
  count: number;
  totalMinor: number;
  onCart: () => void;
  serviceBar?: ReactNode;
}

/** The anchor of a category's section; category ids are slugs (SECTION_ID_PATTERN). */
const sectionId = (categoryId: string) => 'section-' + categoryId;

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export default function Menu({
  data,
  i18n,
  switching,
  switchFailed,
  announced,
  onLocaleChange,
  onSelect,
  onQuickAdd,
  onQuickRemove,
  quantities,
  plainProducts,
  count,
  totalMinor,
  onCart,
  serviceBar,
}: MenuProps) {
  const { t } = i18n;
  const searchLabel = useId();
  const { theme, categories, showcase, showcaseFeatured, select } = useMemo(
    () => indexMenu(data),
    [data],
  );
  const orderedMenu = useMemo(() => ({ ...data, categories }), [data, categories]);
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState(() => categories[0]?.id ?? '');
  const [scrolled, setScrolled] = useState(false);

  const headerRef = useRef<HTMLElement>(null);
  const showcaseImgRef = useRef<HTMLImageElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollLocked = useRef(false);
  const unlockScrollRef = useRef<(() => void) | null>(null);

  const term = normalize(query);
  const { sections } = useMemo(() => select('', term), [term, select]);

  const currentTabId =
    activeId && categories.some((c) => c.id === activeId) ? activeId : (categories[0]?.id ?? '');

  const centerTab = useCallback((id: string) => {
    const rail = tabsRef.current;
    if (!rail) return;
    const target = id
      ? rail.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`)
      : rail.firstElementChild;
    if (!(target instanceof HTMLElement)) return;
    const railBox = rail.getBoundingClientRect();
    const tabBox = target.getBoundingClientRect();
    const tabLeftInRail = tabBox.left - railBox.left + rail.scrollLeft;
    const ideal =
      tabBox.width >= railBox.width
        ? tabLeftInRail
        : tabLeftInRail - (railBox.width - tabBox.width) / 2;
    const maxScroll = Math.max(0, rail.scrollWidth - rail.clientWidth);
    const left = Math.min(maxScroll, Math.max(0, ideal));
    rail.scrollTo({
      left,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, []);

  // Header border/scale on >8px scroll and optional showcase parallax when motion is allowed.
  useEffect(() => {
    let pending = false;
    const update = () => {
      pending = false;
      const y = window.scrollY;
      setScrolled(y > 8);
      const img = showcaseImgRef.current;
      if (!img) return;
      if (prefersReducedMotion()) {
        if (img.style.transform) img.style.transform = '';
      } else if (y < 600) {
        img.style.transform = `translateY(${y * 0.28}px) scale(${1 + y * 0.0004})`;
      }
    };
    const onScroll = () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Release any active scroll-lock listener/timer on unmount.
  useEffect(() => () => unlockScrollRef.current?.(), []);

  // Scroll-spy for the sticky category underline.
  useEffect(() => {
    if (term || typeof IntersectionObserver === 'undefined') return;
    const root = mainRef.current;
    if (!root) return;
    const elements = [...root.querySelectorAll<HTMLElement>('section[data-category-id]')];
    if (!elements.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (scrollLocked.current) return;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const id = (entry.target as HTMLElement).dataset.categoryId;
          if (!id) continue;
          setActiveId(id);
          centerTab(id);
        }
      },
      { rootMargin: '-124px 0px -70% 0px' },
    );
    for (const el of elements) observer.observe(el);
    return () => observer.disconnect();
  }, [sections, term, centerTab]);

  function lockScrollUntilEnd(behavior: ScrollBehavior) {
    unlockScrollRef.current?.();
    scrollLocked.current = true;
    const supportsScrollEnd = typeof window !== 'undefined' && 'onscrollend' in window;
    let timer = 0;

    const unlock = () => {
      scrollLocked.current = false;
      window.clearTimeout(timer);
      window.removeEventListener('scrollend', unlock);
      window.removeEventListener('scroll', onScrollStart);
      if (unlockScrollRef.current === unlock) unlockScrollRef.current = null;
    };

    const onScrollStart = () => {
      window.clearTimeout(timer);
      // Once scrolling starts, wait for scrollend (with a generous safety fallback).
      timer = window.setTimeout(unlock, 2500);
    };

    unlockScrollRef.current = unlock;
    if (supportsScrollEnd) {
      window.addEventListener('scrollend', unlock, { once: true });
      if (behavior === 'smooth') {
        window.addEventListener('scroll', onScrollStart, { passive: true, once: true });
        timer = window.setTimeout(unlock, 250);
      } else {
        timer = window.setTimeout(unlock, 150);
      }
    } else {
      timer = window.setTimeout(unlock, behavior === 'smooth' ? 1000 : 150);
    }
  }

  function chooseCategory(id: string) {
    setQuery('');
    const nextActive = id || (categories[0]?.id ?? '');
    setActiveId(nextActive);
    const behavior: ScrollBehavior = prefersReducedMotion() ? 'instant' : 'smooth';
    lockScrollUntilEnd(behavior);
    centerTab(id);
    requestAnimationFrame(() => {
      if (!id) {
        const firstSection = mainRef.current?.querySelector<HTMLElement>('section[id]');
        if (firstSection) firstSection.scrollIntoView({ behavior, block: 'start' });
        else window.scrollTo({ top: 0, behavior });
        return;
      }
      document.getElementById(sectionId(id))?.scrollIntoView({ behavior, block: 'start' });
    });
  }

  const showcaseTag = showcaseFeatured
    ? theme.selection
      ? i18n.pick(theme.selection)
      : { text: t('menu.picks'), lang: i18n.ui }
    : undefined;
  const rawShowcaseCopy = showcase ? theme.showcaseCopy?.[showcase.id] : undefined;
  const showcaseCopy = rawShowcaseCopy ? i18n.pick(rawShowcaseCopy) : undefined;

  return (
    // Interface language on the container; content nodes carry the menu's own language.
    <div className={styles.menu} lang={i18n.ui}>
      <span className={styles.sr} role="status" data-testid="language-status">
        {announced ? t('language.changed', { language: i18n.languageName(announced) }) : ''}
      </span>
      <MenuHeader
        headerRef={headerRef}
        scrolled={scrolled}
        theme={theme}
        data={data}
        i18n={i18n}
        switching={switching}
        count={count}
        onLocaleChange={onLocaleChange}
        onCart={onCart}
      />
      {switchFailed && (
        <p className={styles.notice} role="alert" data-testid="language-failed">
          {t('language.failed')}
        </p>
      )}
      {showcase && (
        <MenuShowcase
          product={showcase}
          photo={theme.photoFor(showcase.id)}
          tag={showcaseTag}
          copy={showcaseCopy}
          latinWords={theme.latinWords}
          i18n={i18n}
          imgRef={showcaseImgRef}
          onSelect={onSelect}
        />
      )}
      {serviceBar}
      <div className={styles.searchBar}>
        <div className={styles.searchInner}>
          <div className={styles.search}>
            <span id={searchLabel} hidden>
              {t('menu.search')}
            </span>
            <Search aria-hidden="true" size={18} />
            <input
              ref={searchRef}
              data-testid="search"
              type="search"
              // The typed query is in the menu's language; the name comes from the interface text.
              lang={i18n.locale}
              aria-labelledby={searchLabel}
              placeholder={t('menu.search')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button
                type="button"
                aria-label={t('menu.clearSearch')}
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
              >
                <X aria-hidden="true" size={17} />
              </button>
            )}
          </div>
        </div>
      </div>
      <div className={styles.categoryBar}>
        <div className={styles.categoryInner}>
          <CategoryIndex
            data={orderedMenu}
            i18n={i18n}
            active={currentTabId}
            latinWords={theme.latinWords}
            onChoose={chooseCategory}
          />
          <nav className={styles.tabs} aria-label={t('menu.categories')} ref={tabsRef}>
            {categories.map((category) => (
              <button
                type="button"
                key={category.id}
                data-tab-id={category.id}
                className={styles.tab}
                aria-label={category.name}
                aria-current={!term && currentTabId === category.id ? 'true' : undefined}
                onClick={() => chooseCategory(category.id)}
              >
                <span lang={i18n.locale}>
                  {upperName(category.name, i18n.locale, theme.latinWords)}
                </span>
              </button>
            ))}
          </nav>
        </div>
      </div>
      <noscript>
        {/* Without scripts the tabs above cannot jump; plain anchors reach every section. */}
        <nav className={styles.anchors} aria-label={t('menu.categories')}>
          {categories.map((category) => (
            <a
              key={category.id}
              href={'#' + sectionId(category.id)}
              lang={i18n.locale}
              aria-label={category.name}
            >
              {upperName(category.name, i18n.locale, theme.latinWords)}
            </a>
          ))}
        </nav>
      </noscript>
      <main className={styles.results} ref={mainRef}>
        {!!term && (
          <p className={styles.summary} role="status">
            {t('menu.results', { count: sections.reduce((n, s) => n + s.items.length, 0) })}
          </p>
        )}
        {sections.map(({ category, items }) => (
          <section
            key={category.id}
            id={sectionId(category.id)}
            data-category-id={category.id}
            className={styles.section}
          >
            <div className={styles.band}>
              <h2 className={styles.bandTitle} lang={i18n.locale} aria-label={category.name}>
                {upperName(category.name, i18n.locale, theme.latinWords)}
              </h2>
              <span className={styles.bandCount} lang={i18n.ui}>
                {t('menu.categoryCount', { count: items.length })}
              </span>
            </div>
            <div className={styles.rows}>
              {items.map((item) => (
                <ProductRow
                  key={item.id}
                  product={item}
                  photo={theme.photoFor(item.id)}
                  quantity={quantities.get(item.id) ?? 0}
                  hasPlainLine={plainProducts.has(item.id)}
                  latinWords={theme.latinWords}
                  i18n={i18n}
                  onSelect={onSelect}
                  onQuickAdd={onQuickAdd}
                  onQuickRemove={onQuickRemove}
                />
              ))}
            </div>
          </section>
        ))}
        {!sections.length && (
          <div className={styles.empty}>
            <h2>{upperUi(t('menu.empty'), i18n.ui)}</h2>
            <button
              type="button"
              className={styles.emptyBtn}
              onClick={() => {
                setQuery('');
                chooseCategory('');
              }}
            >
              {upperUi(t('menu.showAll'), i18n.ui)}
            </button>
          </div>
        )}
      </main>
      <footer className={styles.end}>
        <span lang={data.defaultLocale}>{data.venue}</span>
        <button
          type="button"
          className={styles.backTop}
          onClick={() =>
            window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'instant' : 'smooth' })
          }
        >
          <ArrowUp size={16} aria-hidden="true" />
          {t('menu.backToTop')}
        </button>
      </footer>
      <CartBar count={count} totalMinor={totalMinor} i18n={i18n} onCart={onCart} />
    </div>
  );
}
