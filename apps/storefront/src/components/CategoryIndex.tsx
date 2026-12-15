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
import type { I18n } from '../i18n';
import { upperName, upperUi } from '../i18n/uppercase';
import type { MenuData } from '../types';
import s from '@qr/guest-theme/CategoryIndex.module.css';

interface Props {
  data: MenuData;
  i18n: I18n;
  active: string;
  latinWords?: readonly string[] | undefined;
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

export default function CategoryIndex({ data, i18n, active, latinWords, onChoose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const uid = useId();
  const { t } = i18n;
  const title = t('menu.categories');
  const categories = [{ id: '', name: t('menu.allCategories') }, ...data.categories];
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
        <span>{upperUi(title, i18n.ui)}</span>
      </button>
      <dialog
        ref={dialog}
        className={s.dialog}
        aria-labelledby={uid}
        lang={i18n.ui}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div className={s.sheet}>
          <div className={s.header}>
            <h2 id={uid} aria-label={title}>
              {upperUi(title, i18n.ui)}
            </h2>
            <button
              type="button"
              className={s.close}
              aria-label={t('action.close')}
              onClick={() => dialog.current?.close()}
            >
              <X size={21} aria-hidden="true" />
            </button>
          </div>
          <div className={s.grid} ref={grid} data-scroll="">
            {categories.map(({ id, name: label }) => {
              const Icon = (Object.hasOwn(icons, id) ? icons[id] : undefined) ?? UtensilsCrossed;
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
                  // A category is named in the menu's language; "All" and the count are interface.
                  lang={id ? i18n.locale : undefined}
                  aria-describedby={descId}
                  onClick={() => {
                    dialog.current?.close();
                    onChoose(id);
                  }}
                >
                  <Icon size={21} strokeWidth={1.65} aria-hidden="true" />
                  <span className={s.text}>
                    {id ? upperName(label, i18n.locale, latinWords) : upperUi(label, i18n.ui)}
                    <small id={descId} lang={i18n.ui}>
                      {t('menu.categoryCount', { count })}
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
