'use client';
import type { ReactNode } from 'react';
import { Check, Minus, Plus, Trash2, Undo2, X } from 'lucide-react';
import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';
import type { Product } from '../types';
import type { Addition } from './cart';
import Pieces from './Pieces';
import type { Labelled } from './receiptLabels';
import s from '@qr/guest-theme/ShoppingParts.module.css';

/** "Group: Choice (+price)" from the catalog, each name marked with its own language. */
export function OptionLine({
  group,
  choice,
  deltaMinor,
  currency,
  i18n,
}: {
  group: Labelled;
  choice: Labelled;
  deltaMinor: number;
  currency?: string;
  i18n: I18n;
}) {
  const params = {
    group: <span lang={group.lang}>{group.text}</span>,
    choice: <span lang={choice.lang}>{choice.text}</span>,
  };
  return (
    <Pieces
      parts={
        deltaMinor > 0
          ? i18n.parts<ReactNode>('options.lineWithDelta', {
              ...params,
              price: i18n.money(deltaMinor, currency),
            })
          : i18n.parts<ReactNode>('options.line', params)
      }
    />
  );
}

export function Stepper({
  value,
  onChange,
  label,
  canRemove = false,
  large = false,
  frozen,
  i18n,
}: {
  value: number;
  onChange: (value: number) => void;
  label: string;
  canRemove?: boolean;
  large?: boolean;
  frozen: boolean;
  i18n: I18n;
}) {
  const { t } = i18n;
  const remove = canRemove && value === 1;
  return (
    <div
      className={large ? `${s.stepper} ${s.stepperLarge}` : s.stepper}
      role="group"
      aria-label={label}
    >
      <button
        type="button"
        aria-label={remove ? t('bag.remove') : t('bag.decrease')}
        onClick={() => onChange(value - 1)}
        disabled={frozen || (!canRemove && value === 1)}
      >
        {remove ? <Trash2 size={16} /> : <Minus size={16} />}
      </button>
      <span aria-live="polite">{value}</span>
      <button
        type="button"
        aria-label={t('bag.increase')}
        disabled={frozen || value === 20}
        onClick={() => onChange(value + 1)}
      >
        <Plus size={16} />
      </button>
    </div>
  );
}

export function NoteField({
  isItem,
  value,
  notesEnabled,
  frozen,
  i18n,
  onChange,
}: {
  isItem: boolean;
  value: string;
  notesEnabled: boolean;
  frozen: boolean;
  i18n: I18n;
  onChange: (value: string) => void;
}) {
  const { t } = i18n;
  // The point does not take notes; a note already in the bag is still sent and refused clearly.
  if (!notesEnabled && !value) return null;
  return (
    <label className={s.note}>
      <span>
        {isItem ? t('note.item') : t('note.order')} <small>{t('note.optional')}</small>
      </span>
      <textarea
        data-testid={isItem ? 'item-note' : 'order-note'}
        maxLength={300}
        rows={2}
        value={value}
        disabled={frozen}
        placeholder={isItem ? t('note.itemPlaceholder') : t('note.orderPlaceholder')}
        onChange={(e) => onChange(e.target.value)}
      />
      {value.length > 240 && (
        <small>
          {i18n.number(value.length)}/{i18n.number(300)}
        </small>
      )}
    </label>
  );
}

export function CloseSheetButton({
  busy,
  i18n,
  onClose,
}: {
  busy: boolean;
  i18n: I18n;
  onClose: () => void;
}) {
  return (
    <button
      type="button"
      data-testid="close-sheet"
      aria-label={i18n.t('action.close')}
      disabled={busy}
      onClick={onClose}
    >
      <X size={20} />
    </button>
  );
}

export function AddedFeedback({
  added,
  product,
  undone,
  visible,
  i18n,
  onKeepChange,
  onUndo,
}: {
  added: Addition | undefined;
  product: Product | undefined;
  undone: boolean;
  visible: boolean;
  i18n: I18n;
  onKeepChange: (keep: boolean) => void;
  onUndo: () => void;
}) {
  const { t } = i18n;
  return (
    <>
      <span className={s.sr} role="status" lang={i18n.ui}>
        {added && product
          ? t('bag.addedStatus', { quantity: added.quantity, name: product.name })
          : undone
            ? t('bag.undone')
            : ''}
      </span>
      {added && product && visible && (
        <div
          className={s.toast}
          data-testid="added-item"
          lang={i18n.ui}
          onMouseEnter={() => onKeepChange(true)}
          onMouseLeave={(e) => {
            if (!e.currentTarget.contains(document.activeElement)) onKeepChange(false);
          }}
          onFocus={() => onKeepChange(true)}
          onBlur={() => onKeepChange(false)}
        >
          <span className={s.tick}>
            <Check size={15} aria-hidden="true" />
          </span>
          <span className={s.addedName}>
            <strong>
              {i18n.number(added.quantity)}&nbsp;×&nbsp;
              <span lang={i18n.locale}>{product.name}</span>
            </strong>
            <small>{t('bag.added')}</small>
          </span>
          <button type="button" data-testid="undo-add" onClick={onUndo}>
            <Undo2 size={16} />
            {upperUi(t('bag.undo'), i18n.ui)}
          </button>
        </div>
      )}
    </>
  );
}
