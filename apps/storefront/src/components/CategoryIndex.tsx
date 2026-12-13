'use client';

import { useId, useRef } from 'react';
import {
  BadgePercent,
  Beef,
  CakeSlice,
  Check,
  Coffee,
  CookingPot,
  Croissant,
  CupSoda,
  Drumstick,
  EggFried,
  Fish,
  GlassWater,
  Hamburger,
  LayoutGrid,
  Leaf,
  Milk,
  Pizza,
  Salad,
  Sandwich,
  Snowflake,
  Soup,
  UtensilsCrossed,
  Wheat,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { Lang, MenuData } from '../types';
import { localName } from './formatting';
import s from '@qr/guest-theme/CategoryIndex.module.css';

interface Props {
  data: MenuData;
  lang: Lang;
  active: string;
  onChoose: (id: string) => void;
}

const icons: Record<string, LucideIcon> = {
  '': LayoutGrid,
  kampanyalar: BadgePercent,
  baslangiclar: Soup,
  salatalar: Salad,
  pizzalar: Pizza,
  burgerler: Hamburger,
  'tavuk-yemekleri': Drumstick,
  'et-yemekleri': Beef,
  'makarna-hamur': CookingPot,
  'balik-yemekleri': Fish,
  'pide-lahmacun': Wheat,
  kahvalti: EggFried,
  tostlar: Sandwich,
  atistirmalik: Croissant,
  tatlilar: CakeSlice,
  'sicak-kahveler': Coffee,
  'soguk-kahveler': CupSoda,
  caylar: Leaf,
  milkshakeler: Milk,
  frozenlar: Snowflake,
  mesrubatlar: GlassWater,
};

export default function CategoryIndex({ data, lang, active, onChoose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const uid = useId();
  const tr = lang === 'tr';
  const title = tr ? 'Kategoriler' : 'Categories';
  const categories = [{ id: '', name: 'Tümü', nameEn: 'All' }, ...data.categories];
  const counts = new Map<string, number>();
  for (const item of data.items)
    counts.set(item.categoryId, (counts.get(item.categoryId) ?? 0) + 1);
  return (
    <>
      <button
        type="button"
        className={s.trigger}
        aria-label={title}
        aria-haspopup="dialog"
        data-testid="category-index"
        onClick={() => {
          dialog.current?.showModal();
          const selected = grid.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
          selected?.focus({ preventScroll: true });
          selected?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        }}
      >
        <LayoutGrid size={19} aria-hidden="true" />
        <span>{title}</span>
      </button>
      <dialog
        ref={dialog}
        className={s.dialog}
        aria-labelledby={uid}
        lang={lang}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div className={s.sheet}>
          <div className={s.header}>
            <h2 id={uid}>{title}</h2>
            <button
              type="button"
              className={s.close}
              aria-label={tr ? 'Kapat' : 'Close'}
              onClick={() => dialog.current?.close()}
            >
              <X size={21} aria-hidden="true" />
            </button>
          </div>
          <div className={s.grid} ref={grid}>
            {categories.map(({ id, name, nameEn }) => {
              const Icon = (Object.hasOwn(icons, id) ? icons[id] : undefined) ?? UtensilsCrossed;
              const label = localName({ name, nameEn }, lang);
              const count = id ? (counts.get(id) ?? 0) : data.items.length;
              const descId = uid + '-' + id;
              return (
                <button
                  key={id}
                  type="button"
                  className={s.entry}
                  aria-pressed={active === id}
                  data-testid={'category-' + (id || 'all')}
                  aria-label={label}
                  aria-describedby={descId}
                  onClick={() => {
                    dialog.current?.close();
                    onChoose(id);
                  }}
                >
                  <Icon size={21} strokeWidth={1.65} aria-hidden="true" />
                  <span className={s.text}>
                    {label}
                    <small id={descId}>
                      {count} {tr ? 'ürün' : count === 1 ? 'item' : 'items'}
                    </small>
                  </span>
                  {active === id && <Check className={s.check} size={16} aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </div>
      </dialog>
    </>
  );
}
