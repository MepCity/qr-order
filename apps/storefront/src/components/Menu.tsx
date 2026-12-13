'use client';

import { useRef, useState } from 'react';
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
import type { Lang, MenuData, Product } from '../types';
import { imageFor } from '../visuals';
import CategoryIndex from './CategoryIndex';
import styles from './Menu.module.css';

interface MenuProps {
  data: MenuData;
  lang: Lang;
  onLangChange: (l: Lang) => void;
  onSelect: (p: Product) => void;
  quantities: ReadonlyMap<string, number>;
  onQuickAdd: (p: Product) => void;
  count: number;
  totalMinor: number;
  onCart: () => void;
}

const picks = ['iced-latte', 'frambuazli-cheesecake', 'cappuccino', 'cevizli-brownie'];

function normalize(value: string) {
  return value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ı', 'i').trim();
}

function Wordmark() {
  return (
    <span className={styles.brand} aria-label="Luwi House Coffee" role="img">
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
        <b>luwi</b>
        <small>HOUSE COFFEE</small>
      </span>
    </span>
  );
}

function Star() {
  return (
    <svg viewBox="0 0 32 32" className={styles.star} aria-hidden="true" fill="currentColor">
      <path d="M16 0Q17 15 32 16Q17 17 16 32Q15 17 0 16Q15 15 16 0Z" />
      <path d="M5 5Q16 14 27 5Q18 16 27 27Q16 18 5 27Q14 16 5 5Z" />
    </svg>
  );
}

export default function Menu({
  data,
  lang,
  onLangChange,
  onSelect,
  onQuickAdd,
  quantities,
  count,
  totalMinor,
  onCart,
}: MenuProps) {
  const tr = lang === 'tr';
  const isLuwi = data.brand === 'luwi';
  const [query, setQuery] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const rail = useRef<HTMLDivElement>(null);
  const hero = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLElement>(null);
  const nameOf = (entry: { name: string; nameEn: string }) => (tr ? entry.name : entry.nameEn);
  const money = new Intl.NumberFormat(tr ? 'tr-TR' : 'en-GB', {
    maximumFractionDigits: 2,
  });
  const price = (amount: number) => money.format(amount / 100) + '\u00a0₺';
  const point = tr
    ? data.point
    : data.point
        .replace('Salon', 'Indoor')
        .replace('Bahçe', 'Garden')
        .replace('Masa', 'Table')
        .replace('Oda', 'Room');
  const term = normalize(query);
  const featured =
    !isLuwi || categoryId || term
      ? []
      : picks
          .map((id) => data.items.find((item) => item.id === id))
          .filter((item): item is Product => !!item?.available && !!imageFor(item.id));
  const priority = ['sicak-kahveler', 'soguk-kahveler', 'tatlilar', 'kampanyalar', 'kahvalti'];
  const rank = (id: string) => (priority.includes(id) ? priority.indexOf(id) : priority.length);
  const categories = isLuwi
    ? [...data.categories].sort((a, b) => rank(a.id) - rank(b.id))
    : data.categories;
  const sections = categories
    .filter((category) => !categoryId || category.id === categoryId)
    .map((category) => {
      const categoryMatch = normalize(category.name + ' ' + category.nameEn).includes(term);
      const items = data.items.filter(
        (product) =>
          product.categoryId === category.id &&
          !featured.includes(product) &&
          (categoryMatch || normalize(product.name + ' ' + product.nameEn).includes(term)),
      );
      return { category, items };
    })
    .filter((section) => section.items.length);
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
    const src = isLuwi ? imageFor(product.id) : undefined;
    return (
      <article key={product.id} className={large ? styles.pick : styles.item}>
        <button
          type="button"
          data-testid={'product-' + product.id}
          className={styles.detail}
          onClick={() => onSelect(product)}
          disabled={!product.available}
          aria-haspopup="dialog"
        >
          {src && (
            <span className={styles.photo}>
              <img src={src} loading={large ? 'eager' : 'lazy'} alt="" draggable={false} />
            </span>
          )}
          <span className={styles.details}>
            <span className={styles.productName}>{nameOf(product)}</span>
            <span className={styles.price}>{price(product.priceMinor)}</span>
          </span>
        </button>
        {product.available ? (
          <button
            type="button"
            data-testid={'quick-add-' + product.id}
            aria-label={
              tr ? nameOf(product) + ' sepete ekle' : 'Add ' + nameOf(product) + ' to bag'
            }
            onClick={() => onQuickAdd(product)}
            data-active={quantity || undefined}
            aria-description={
              quantity ? (tr ? 'Sepette ' + quantity + ' adet' : quantity + ' in bag') : undefined
            }
            className={styles.plus}
          >
            {quantity}
            <Plus aria-hidden="true" size={20} strokeWidth={2} />
          </button>
        ) : (
          <span className={styles.sold}>{tr ? 'Kapalı' : 'Unavailable'}</span>
        )}
      </article>
    );
  }

  return (
    <div className={styles.menu} lang={lang}>
      <header className={styles.header} ref={top}>
        {isLuwi ? <Wordmark /> : <strong>{data.venue}</strong>}
        <div className={styles.location}>
          <MapPin size={17} aria-hidden="true" />
          <span>{point}</span>
          <small>Demo</small>
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.language}
            data-testid="language"
            onClick={() => onLangChange(tr ? 'en' : 'tr')}
            aria-label={tr ? 'Switch to English' : 'Türkçeye geç'}
          >
            <Globe2 aria-hidden="true" size={18} />
            {tr ? 'EN' : 'TR'}
          </button>
          <button
            type="button"
            data-testid="open-cart"
            className={styles.cart}
            onClick={onCart}
            aria-label={(tr ? 'Sepetim' : 'My bag') + ', ' + count}
          >
            <ShoppingBag aria-hidden="true" size={18} />
            <span>{tr ? 'Sepetim' : 'My bag'}</span>
            <b>{count}</b>
          </button>
        </div>
      </header>
      <div className={styles.hero} ref={hero}>
        {isLuwi && <img alt="" src="/house.webp" fetchPriority="high" />}
        <div className={styles.copy}>
          <div className={styles.eyebrow}>{data.venue}</div>
          <h1>{isLuwi ? (tr ? 'Kahve molası' : 'Coffee break') : tr ? 'Menü' : 'Menu'}</h1>
          {isLuwi && categories.some((c) => c.id === 'sicak-kahveler') && (
            <button
              className={styles.explore}
              type="button"
              onClick={() => chooseCategory('sicak-kahveler')}
            >
              {tr ? 'Sıcak kahveleri keşfet' : 'Explore hot coffees'} <ArrowRight size={17} />
            </button>
          )}
        </div>
      </div>
      <div className={styles.toolbar}>
        <CategoryIndex
          data={{ ...data, categories }}
          lang={lang}
          active={categoryId}
          onChoose={chooseCategory}
        />
        <div className={styles.search}>
          <Search aria-hidden="true" size={19} />
          <input
            ref={search}
            data-testid="search"
            type="search"
            aria-label={tr ? 'Menüde ara' : 'Search menu'}
            placeholder={tr ? 'Ne aramıştınız?' : 'Search the menu'}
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
              aria-label={tr ? 'Aramayı temizle' : 'Clear search'}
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
        <nav className={styles.categories} aria-label={tr ? 'Kategoriler' : 'Categories'}>
          <button
            className={styles.prev}
            type="button"
            aria-label={tr ? 'Önceki kategoriler' : 'Previous categories'}
            onClick={() => shift(-1)}
          >
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <div className={styles.scroller} ref={rail}>
            {[{ id: '', name: 'Tümü', nameEn: 'All' }, ...categories].map((category) => (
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
                {nameOf(category)}
              </button>
            ))}
          </div>
          <button
            className={styles.next}
            type="button"
            aria-label={tr ? 'Sonraki kategoriler' : 'Next categories'}
            onClick={() => shift(1)}
          >
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </nav>
      </div>
      <main className={styles.results}>
        {!!term && (
          <p className={styles.summary} role="status">
            {sections.reduce((n, s) => n + s.items.length, 0)} {tr ? 'sonuç' : 'results'}
          </p>
        )}
        {featured.length > 0 && (
          <section>
            <h2 className={styles.heading}>
              <Star />
              {tr ? 'Luwi Seçkisi' : 'Luwi Picks'}
            </h2>
            <div className={styles.picks}>{featured.map((item) => productButton(item, true))}</div>
          </section>
        )}
        {sections.map(({ category, items }) => (
          <section key={category.id}>
            <h2 className={styles.heading}>{nameOf(category)}</h2>
            <div className={styles.list}>{items.map((item) => productButton(item))}</div>
          </section>
        ))}
        {!sections.length && !featured.length && (
          <div className={styles.empty}>
            <h2>{tr ? 'Ürün bulunamadı' : 'No items found'}</h2>
            <button
              type="button"
              onClick={() => {
                setCategoryId('');
                setQuery('');
                rail.current?.scrollTo({ left: 0 });
                revealSections();
              }}
            >
              {tr ? 'Tüm menüyü göster' : 'Show full menu'}
            </button>
          </div>
        )}
      </main>
      <footer className={styles.end}>
        <span>{data.venue}</span>
        <button type="button" onClick={() => top.current?.scrollIntoView()}>
          <ArrowUp size={16} aria-hidden="true" />
          {tr ? 'Başa dön' : 'Back to top'}
        </button>
      </footer>
      {count > 0 && (
        <button type="button" className={styles.floating} data-testid="view-cart" onClick={onCart}>
          <b>{count}</b>
          <span>{tr ? 'Sepeti görüntüle' : 'View bag'}</span>
          <strong>{price(totalMinor)}</strong>
        </button>
      )}
    </div>
  );
}
