'use client';
import type { RefObject } from 'react';
import { ArrowLeft, MapPin } from 'lucide-react';
import { guestTheme } from '@qr/guest-theme';
import ps from '@qr/guest-theme/ProductSheet.module.css';
import s from '@qr/guest-theme/Shopping.module.css';
import type { I18n } from '../i18n';
import { upperName, upperUi } from '../i18n/uppercase';
import type { MenuData, Product } from '../types';
import OptionPicker from './OptionPicker';
import { missingGroups, toSelections, unitPrice, type Picks } from './options';
import type { ShoppingState } from './shoppingState';
import { CloseSheetButton, NoteField, Stepper } from './ShoppingParts';

export interface ProductPanelProps {
  item: Product;
  data: Pick<MenuData, 'brand' | 'point' | 'notes'>;
  draft: Pick<
    ShoppingState,
    'editing' | 'qty' | 'note' | 'refused' | 'refusedChoices' | 'showMissing' | 'busy'
  >;
  picks: Picks;
  frozen: boolean;
  i18n: I18n;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onBack: () => void;
  onClose: () => void;
  onQtyChange: (qty: number) => void;
  onNoteChange: (note: string) => void;
  onPicksChange: (picks: Picks) => void;
  onSave: () => void;
}

export default function ProductPanel({
  item,
  data,
  draft,
  picks,
  frozen,
  i18n,
  headingRef,
  onBack,
  onClose,
  onQtyChange,
  onNoteChange,
  onPicksChange,
  onSave,
}: ProductPanelProps) {
  const { t, money: price } = i18n;
  const { editing, qty, note, refused, refusedChoices, showMissing, busy } = draft;
  const theme = guestTheme(data.brand);
  const photo = theme.photoFor(item.id);
  const missing = missingGroups(item.optionGroups, picks);
  const unitMinor = unitPrice(item, toSelections(item.optionGroups, picks));
  const rawCopy = theme.showcaseCopy?.[item.id];
  const copy = rawCopy ? i18n.pick(rawCopy) : undefined;

  return (
    <>
      <div className={`${s.top} ${s.topCompact}`}>
        {editing !== undefined ? (
          <button type="button" className={s.back} onClick={onBack}>
            <ArrowLeft size={17} />
            {t('bag.back')}
          </button>
        ) : (
          <span lang={i18n.locale}>
            <MapPin size={15} aria-hidden="true" />
            {data.point}
          </span>
        )}
        <CloseSheetButton busy={busy} i18n={i18n} onClose={onClose} />
      </div>
      <div className={`${s.scroll} ${s.scrollFlush}`} data-scroll="">
        <div className={ps.productHead}>
          {photo && (
            <img
              className={ps.hero}
              src={photo}
              width={230}
              height={230}
              alt=""
              draggable={false}
            />
          )}
          {item.optionGroups.length > 0 && (
            <small className={ps.kicker} lang={i18n.ui}>
              {upperUi(t('product.customizeLabel'), i18n.ui)}
            </small>
          )}
          <h2
            id="shopping-title"
            tabIndex={-1}
            ref={headingRef}
            lang={i18n.locale}
            aria-label={item.name}
          >
            {upperName(item.name, i18n.locale, theme.latinWords)}
          </h2>
          {copy?.text && <p lang={copy.lang}>{copy.text}</p>}
          <div className={s.meta}>{price(item.priceMinor)}</div>
          {item.optionGroups.length > 0 && (
            <p className={ps.unitPrice} aria-live="polite" data-testid="item-price">
              {t('product.unitPrice', { price: price(unitMinor) })}
            </p>
          )}
        </div>
        {item.optionGroups.length > 0 && (
          <OptionPicker
            groups={item.optionGroups}
            picks={picks}
            onChange={onPicksChange}
            latinWords={theme.latinWords}
            i18n={i18n}
            disabled={frozen || !item.available}
            refused={refused}
            refusedChoices={refusedChoices}
            showMissing={showMissing}
          />
        )}
        <div className={ps.padBlock}>
          <NoteField
            isItem
            value={note}
            notesEnabled={data.notes}
            frozen={frozen}
            i18n={i18n}
            onChange={onNoteChange}
          />
          {!item.available && <p className={s.warning}>{t('product.soldOutNow')}</p>}
        </div>
      </div>
      <div className={s.footer}>
        {item.available && missing.length > 0 && (
          <p
            className={ps.missing}
            id="missing-options"
            role="status"
            data-testid="missing-options"
          >
            {t(showMissing ? 'product.chooseBeforeAdding' : 'product.choose', {
              groups: i18n.list(missing.map((group) => group.name)),
            })}
          </p>
        )}
        <div className={s.actions}>
          <Stepper
            value={qty}
            onChange={onQtyChange}
            label={t('product.quantity')}
            large
            frozen={frozen}
            i18n={i18n}
          />
          <button
            type="button"
            className={s.primary}
            data-testid="add-item"
            disabled={!item.available || frozen}
            // Stays focusable while options are missing, so pressing it says what is.
            aria-disabled={(item.available && missing.length > 0) || undefined}
            aria-describedby={item.available && missing.length ? 'missing-options' : undefined}
            onClick={onSave}
          >
            <span>
              {upperUi(editing !== undefined ? t('product.update') : t('product.add'), i18n.ui)}
            </span>
            <b>{price(unitMinor * qty)}</b>
          </button>
        </div>
      </div>
    </>
  );
}
