'use client';

import { ChevronRight, MapPin } from 'lucide-react';
import { useEffect, useState, type RefObject } from 'react';
import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';
import type { MenuData } from '../types';
import { BillScopeSelector } from './BillScopeSelector';
import { BillSummaryCard } from './BillSummaryCard';
import {
  BuyerFieldsForm,
  EMPTY_BUYER_DRAFT,
  validateBuyerDraft,
  type BuyerDraft,
} from './BuyerFieldsForm';
import type { GuestRoundDto } from './guestApi';
import { PayWaitingCard } from './PayWaitingCard';
import { CloseSheetButton } from './ShoppingParts';
import { useBillChoice } from './useBillChoice';
import type { GuestBillState } from './useGuestBill';
import b from '@qr/guest-theme/Bill.module.css';
import o from '@qr/guest-theme/Orders.module.css';
import s from '@qr/guest-theme/Shopping.module.css';

/** While the sheet is open the bill is read again (conditionally) this often. */
const BILL_REFRESH_MS = 10_000;

export default function BillPanel({
  billState,
  rounds,
  data,
  busy,
  i18n,
  headingRef,
  onClose,
}: {
  readonly billState: GuestBillState;
  readonly rounds: readonly GuestRoundDto[];
  readonly data: Pick<MenuData, 'point'>;
  readonly busy: boolean;
  readonly i18n: I18n;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
  readonly onClose: () => void;
}) {
  const { t, money } = i18n;
  const { bill, loading, billError, activePayment, phase, starting } = billState;
  const pick = useBillChoice(bill, i18n.locale);
  const [splitOpen, setSplitOpen] = useState(false);
  const [splitPeople, setSplitPeople] = useState('2');
  const [buyerDraft, setBuyerDraft] = useState<BuyerDraft>(EMPTY_BUYER_DRAFT);
  const [localError, setLocalError] = useState<string | null>(null);

  const { pollBill } = billState;
  useEffect(() => {
    // Another guest's payment or a newly accepted round changes what can be paid.
    const timer = window.setInterval(pollBill, BILL_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [pollBill]);

  const isWaiting = activePayment !== null && phase !== null && phase !== 'done';
  const owed = !!bill && bill.tablePayableMinor > 0;
  const canPay = !!bill && bill.online && bill.customMaxMinor > 0;
  // Everything owed is held by payments in progress (this guest's or another's).
  const allHeld = !!bill && bill.online && owed && bill.customMaxMinor === 0;

  function handlePay() {
    if (!bill || !canPay || starting || isWaiting) return;
    setLocalError(null);
    billState.clearPayFeedback();
    const request = pick.submitRequest();
    if (!request) return;
    const buyerCheck = validateBuyerDraft(bill.buyerFields, buyerDraft);
    if (!buyerCheck.ok) {
      setLocalError(t(buyerCheck.errorKey));
      return;
    }
    setBuyerDraft(EMPTY_BUYER_DRAFT);
    void billState.startPayment({
      ...request,
      ...(buyerCheck.buyer ? { buyer: buyerCheck.buyer, buyerConsent: buyerCheck.consent } : {}),
    });
  }

  return (
    <>
      <div className={s.top}>
        <h2 id="shopping-title" tabIndex={-1} ref={headingRef} aria-label={t('bill.title')}>
          {upperUi(t('bill.title'), i18n.ui)}
        </h2>
        <span lang={i18n.locale}>
          <MapPin size={15} />
          {data.point}
        </span>
        <CloseSheetButton busy={busy || starting} i18n={i18n} onClose={onClose} />
      </div>
      <div className={s.scroll} data-scroll="" data-testid="bill-panel">
        {loading && !bill && <p data-testid="bill-loading">{t('bill.loading')}</p>}
        {billError && (
          // No bill yet: nothing to show. A bill already shown stays, marked as possibly old.
          <div
            className={o.confirmBox}
            role={bill ? 'status' : 'alert'}
            data-testid={bill ? 'bill-stale' : 'bill-error'}
          >
            <span>{t(bill ? 'bill.refreshFailed' : 'bill.loadFailed')}</span>
            <div className={o.actionRow}>
              <button
                type="button"
                className={o.secondaryBtn}
                onClick={billState.refreshBill}
                data-testid={bill ? 'bill-stale-retry' : 'bill-error-retry'}
              >
                {upperUi(t('action.retry'), i18n.ui)}
              </button>
            </div>
          </div>
        )}
        {bill && (
          <>
            <BillSummaryCard bill={bill} rounds={rounds} i18n={i18n} />
            {!owed && (
              <div className={b.empty} data-testid="bill-nothing-due">
                <p className={b.emptyTitle}>{upperUi(t('bill.nothingDue'), i18n.ui)}</p>
              </div>
            )}
            {owed && !bill.online && (
              <p className={o.reasonBox} data-testid="bill-online-disabled">
                {t('bill.onlineDisabled')}
              </p>
            )}
            {allHeld && !isWaiting && (
              <p className={o.reasonBox} data-testid="bill-all-held">
                {t('bill.allHeld')}
              </p>
            )}
            <PayWaitingCard billState={billState} i18n={i18n} />
            {canPay && !isWaiting && (
              <>
                {pick.scopeCleared !== null && (
                  <p className={o.reasonBox} role="alert" data-testid="bill-scope-cleared">
                    {t('bill.scopeCleared')}
                  </p>
                )}
                {pick.changedTo !== null && (
                  <p className={o.reasonBox} role="alert" data-testid="bill-amount-changed">
                    {t('bill.amountUpdated', { amount: money(pick.changedTo, bill.currency) })}
                  </p>
                )}
                <BillScopeSelector
                  bill={bill}
                  choice={pick.choice}
                  customInput={pick.customInput}
                  customError={pick.customError}
                  splitPeople={splitPeople}
                  splitOpen={splitOpen}
                  disabled={starting}
                  i18n={i18n}
                  onChoiceChange={(next) => {
                    pick.selectChoice(next);
                    setLocalError(null);
                  }}
                  onCustomInputChange={pick.changeCustom}
                  onCustomBlur={pick.blurCustom}
                  onSplitApply={pick.setCustomMinor}
                  onSplitPeopleChange={setSplitPeople}
                  onSplitToggle={() => setSplitOpen((v) => !v)}
                />
                <BuyerFieldsForm
                  fields={bill.buyerFields}
                  draft={buyerDraft}
                  error={null}
                  disabled={starting}
                  i18n={i18n}
                  onChange={setBuyerDraft}
                />
                {localError && (
                  <p className={o.reasonBox} role="alert" data-testid="bill-local-error">
                    {localError}
                  </p>
                )}
              </>
            )}
          </>
        )}
      </div>
      <div className={s.footer}>
        {canPay && !isWaiting ? (
          <button
            type="button"
            className={s.primary}
            disabled={starting || pick.choice === null}
            onClick={handlePay}
            data-testid="bill-pay-submit"
            data-amount-minor={pick.request?.amountMinor ?? 0}
          >
            <span>
              {upperUi(starting ? t('bill.starting') : t('bill.payButtonPlain'), i18n.ui)}
            </span>
            {!starting && pick.request && <b>{money(pick.request.amountMinor, bill.currency)}</b>}
          </button>
        ) : (
          <button
            type="button"
            className={s.primary}
            onClick={onClose}
            data-testid="bill-back-to-menu"
          >
            {upperUi(t('bag.backToMenu'), i18n.ui)}
            <ChevronRight size={17} />
          </button>
        )}
      </div>
    </>
  );
}
