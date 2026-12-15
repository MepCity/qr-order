'use client';
import { useRef, type RefObject } from 'react';
import {
  Check,
  ChevronRight,
  Coffee,
  CreditCard,
  DoorOpen,
  MapPin,
  Pencil,
  ReceiptText,
  Truck,
} from 'lucide-react';
import { guestTheme } from '@qr/guest-theme';
import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';
import type { MenuData, Method, Product } from '../types';
import { chosenMethod, lineKey, totals, type Cart } from './cart';
import type { LineState } from './lineState';
import { chosenLabels } from './options';
import { UNVERIFIED, type Problem } from './submission';
import { CloseSheetButton, NoteField, OptionLine, Stepper } from './ShoppingParts';
import cs from '@qr/guest-theme/CartSheet.module.css';
import s from '@qr/guest-theme/Shopping.module.css';

const methodIcons = {
  PAY_LATER: ReceiptText,
  ONLINE: CreditCard,
  ROOM_CHARGE: DoorOpen,
  ON_DELIVERY: Truck,
} satisfies Record<Method, unknown>;

export interface CartPanelProps {
  data: Pick<MenuData, 'brand' | 'point' | 'notes' | 'mode' | 'policy'>;
  cart: Cart;
  states: readonly LineState[];
  products: ReadonlyMap<string, Product>;
  busy: boolean;
  problem: Problem | undefined;
  i18n: I18n;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
  onOpenReceipt: () => void;
  onEditLine: (product: Product, index: number) => void;
  onChangeQuantity: (index: number, quantity: number) => void;
  onOrderNoteChange: (note: string) => void;
  onPaymentChange: (method: Method) => void;
  onKeepAsDraft: () => void;
  onReload: () => void;
  onAcceptPrices: () => void;
  onSubmit: () => void;
}

export default function CartPanel({
  data,
  cart,
  states,
  products,
  busy,
  problem,
  i18n,
  headingRef,
  onClose,
  onOpenReceipt,
  onEditLine,
  onChangeQuantity,
  onOrderNoteChange,
  onPaymentChange,
  onKeepAsDraft,
  onReload,
  onAcceptPrices,
  onSubmit,
}: CartPanelProps) {
  const { t } = i18n;
  const paymentGroup = useRef<HTMLFieldSetElement>(null);
  const { photoFor } = guestTheme(data.brand);
  const lines = cart.items;
  const pending = cart.pending;
  // A waiting attempt is shown as it was sent: its own amounts, currency and option surcharges.
  const price = (minor: number) => i18n.money(minor, pending?.body.currency);
  const receipt = cart.receipt;
  const frozen = !!pending || busy;
  const demo = data.mode === 'DEMO';
  const payment = chosenMethod(cart, data.policy.methods);
  const { totalMinor } = totals(lines);
  const needsChoice = !payment && data.policy.methods.length > 1;
  const unverified = !!problem && UNVERIFIED.has(problem);
  const soldOut = states.some((state) => state.kind === 'unavailable');
  const reselect = states.some((state) => state.kind === 'selection');
  const changed = states.some((state) => state.kind === 'price');
  const orderNoteRefused = !data.notes && !!cart.note;
  const notesRefused = orderNoteRefused || states.some((state) => state.kind === 'note');

  function showPaymentOptions() {
    const group = paymentGroup.current;
    if (!group) return;
    group.querySelector('input')?.focus({ preventScroll: true });
    group.scrollIntoView({
      block: 'center',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    });
  }

  return (
    <>
      <div className={s.top}>
        <h2 id="shopping-title" tabIndex={-1} ref={headingRef} aria-label={t('bag.title')}>
          {upperUi(t('bag.title'), i18n.ui)}
        </h2>
        <span lang={i18n.locale}>
          <MapPin size={15} />
          {data.point}
        </span>
        <CloseSheetButton busy={busy} i18n={i18n} onClose={onClose} />
      </div>
      <div className={s.scroll} data-scroll="">
        {receipt && (
          <button
            type="button"
            className={cs.lastReceipt}
            data-testid="last-receipt"
            disabled={busy}
            onClick={onOpenReceipt}
          >
            <ReceiptText size={17} />
            {t('receipt.last')}
            <span>#{receipt.id.slice(0, 8).toUpperCase()}</span>
            <ChevronRight size={17} />
          </button>
        )}
        {!lines.length ? (
          <div className={cs.empty}>
            <p className={cs.emptyTitle}>{upperUi(t('bag.empty'), i18n.ui)}</p>
          </div>
        ) : (
          <>
            {lines.map((line, i) => {
              const p = products.get(line.productId);
              const label = p ? p.name : line.productId;
              const img = p && photoFor(p.id);
              const state = states[i] ?? { kind: 'ok' };
              const chosen = chosenLabels(p, line.selections).map((option) =>
                pending
                  ? {
                      ...option,
                      deltaMinor: pending.deltas?.[option.groupId + ':' + option.choiceId] ?? 0,
                    }
                  : option,
              );
              return (
                <div
                  key={lineKey(line)}
                  className={cs.line}
                  data-testid={'line-' + line.productId}
                  data-issue={pending || state.kind === 'ok' ? undefined : state.kind}
                >
                  {img ? (
                    <img className={cs.thumb} src={img} alt="" />
                  ) : (
                    <span className={cs.thumb}>
                      <Coffee size={21} />
                    </span>
                  )}
                  <div className={cs.body}>
                    <div className={s.spread}>
                      <strong lang={p ? i18n.locale : undefined}>{label}</strong>
                      <b>{price(line.expectedUnitMinor * line.quantity)}</b>
                    </div>
                    {chosen.length > 0 && (
                      <ul
                        className={s.chosen}
                        aria-label={t('bag.options')}
                        data-testid="chosen-options"
                      >
                        {chosen.map((option) => (
                          <li key={option.groupId + ':' + option.choiceId}>
                            <OptionLine
                              group={{ text: option.group, lang: i18n.locale }}
                              choice={{ text: option.choice, lang: i18n.locale }}
                              deltaMinor={option.deltaMinor}
                              {...(pending ? { currency: pending.body.currency } : {})}
                              i18n={i18n}
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                    {line.note && <div className={s.lineNote}>{line.note}</div>}
                    {!pending &&
                      (state.kind === 'unavailable' ? (
                        <span className={s.warning}>{t('bag.lineSoldOut')}</span>
                      ) : state.kind === 'selection' ? (
                        <span className={s.warning}>{t('bag.lineReselect')}</span>
                      ) : state.kind === 'note' ? (
                        <span className={s.warning} data-testid="line-note-refused">
                          {t('bag.lineNoteRefused')}
                        </span>
                      ) : state.kind === 'price' ? (
                        <span className={s.warning}>
                          {t('bag.lineNewPrice', { price: price(state.currentUnitMinor) })}
                        </span>
                      ) : null)}
                    <div className={`${s.spread} ${cs.lineActions}`}>
                      {p && (
                        <button
                          className={cs.edit}
                          disabled={frozen || state.kind === 'unavailable'}
                          onClick={() => onEditLine(p, i)}
                          data-testid="edit-line"
                        >
                          <Pencil size={14} />
                          {t('bag.edit')}
                        </button>
                      )}
                      <Stepper
                        value={line.quantity}
                        onChange={(q) => onChangeQuantity(i, q)}
                        label={label}
                        canRemove
                        frozen={frozen}
                        i18n={i18n}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
            {lines.length >= 40 && <p>{t('bag.lineLimit', { max: 40 })}</p>}
            <NoteField
              isItem={false}
              value={cart.note}
              notesEnabled={data.notes}
              frozen={frozen}
              i18n={i18n}
              onChange={onOrderNoteChange}
            />
            {orderNoteRefused && !pending && (
              <p className={s.warning} data-testid="order-note-refused">
                {t('bag.orderNoteRefused')}
              </p>
            )}
            <fieldset ref={paymentGroup} className={cs.payments} disabled={frozen}>
              <legend>{upperUi(t('payment.legend'), i18n.ui)}</legend>
              {(pending ? [pending.body.payment] : data.policy.methods).map((m) => {
                const Icon = methodIcons[m];
                return (
                  <label key={m} data-testid={'payment-' + m}>
                    <input
                      type="radio"
                      name="payment"
                      checked={payment === m}
                      onChange={() => onPaymentChange(m)}
                    />
                    <Icon size={19} />
                    {t(`payment.${m}`)}
                    <span>{payment === m && <Check size={13} />}</span>
                  </label>
                );
              })}
              {!payment && !needsChoice && <p role="alert">{t('payment.closed')}</p>}
            </fieldset>
          </>
        )}
      </div>
      <div className={s.footer}>
        {lines.length > 0 ? (
          <>
            {demo && <p className={cs.demoNotice}>{t('bag.demo')}</p>}
            {problem && (
              <p className={s.warning} role="alert" data-testid="order-problem">
                {t(`problem.${problem}`)}
              </p>
            )}
            {unverified ? (
              <button
                type="button"
                className={s.primary}
                data-testid="keep-draft"
                disabled={busy}
                onClick={onKeepAsDraft}
              >
                {upperUi(t('bag.keepDraft'), i18n.ui)}
              </button>
            ) : problem === 'recheck' ? (
              <button className={s.primary} aria-label={t('bag.refreshMenu')} onClick={onReload}>
                {upperUi(t('bag.refreshMenu'), i18n.ui)}
              </button>
            ) : changed && !soldOut && !reselect && !pending ? (
              <button className={s.primary} data-testid="accept-prices" onClick={onAcceptPrices}>
                {upperUi(t('bag.acceptPrices'), i18n.ui)}
              </button>
            ) : (
              <button
                type="button"
                className={s.primary}
                data-testid="submit-order"
                disabled={
                  busy ||
                  (!payment && !needsChoice) ||
                  (!pending && (soldOut || reselect || notesRefused))
                }
                onClick={needsChoice ? showPaymentOptions : onSubmit}
              >
                {upperUi(
                  busy
                    ? t('bag.submitting')
                    : pending
                      ? t('bag.retry')
                      : needsChoice
                        ? t('bag.choosePayment')
                        : problem === 'released' || problem === 'alreadySent'
                          ? t('bag.sendAsNew')
                          : t('bag.placeOrder'),
                  i18n.ui,
                )}
                <b>{price(totalMinor)}</b>
              </button>
            )}
          </>
        ) : (
          <button className={s.primary} data-testid="back-to-menu" onClick={onClose}>
            {upperUi(t('bag.backToMenu'), i18n.ui)}
            <ChevronRight size={17} />
          </button>
        )}
      </div>
    </>
  );
}
