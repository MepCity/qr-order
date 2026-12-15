'use client';

import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';
import type { GuestRoundDto } from './guestApi';
import type { GuestBillDto } from './guestPayApi';
import { paymentStateKey } from './payLogic';
import { RoundPayInfo } from './RoundPayInfo';
import b from '@qr/guest-theme/Bill.module.css';
import o from '@qr/guest-theme/Orders.module.css';

export function BillSummaryCard({
  bill,
  rounds,
  i18n,
}: {
  readonly bill: GuestBillDto;
  readonly rounds: readonly GuestRoundDto[];
  readonly i18n: I18n;
}) {
  const { t, money } = i18n;
  const roundById = new Map(rounds.map((r) => [r.id, r]));

  return (
    <>
      <section className={b.section} aria-label={t('bill.ownSection')}>
        <h3 className={b.sectionTitle}>{upperUi(t('bill.ownSection'), i18n.ui)}</h3>
        {bill.own.length === 0 ? (
          <p className={o.payHint}>{t('bill.ownEmpty')}</p>
        ) : (
          bill.own.map((ownRound) => {
            const full = roundById.get(ownRound.roundId);
            const roundLabel =
              ownRound.number !== null
                ? t('orders.roundNumber', { number: ownRound.number })
                : t('orders.roundFallback');
            return (
              <div key={ownRound.roundId} className={b.roundBlock}>
                <div className={b.row}>
                  <strong>{upperUi(roundLabel, i18n.ui)}</strong>
                  <strong className={b.rowAmount}>
                    {money(ownRound.totalMinor, bill.currency)}
                  </strong>
                </div>
                {full && (
                  <ul className={o.lineList}>
                    {full.lines.map((line) => (
                      <li key={line.position} className={o.lineRow}>
                        <span
                          className={`${o.lineName} ${line.voided ? (o.voidedLine ?? '') : ''}`}
                        >
                          {i18n.number(line.quantity)} × {line.name}
                        </span>
                        <span
                          className={`${o.lineAmount} ${line.voided ? (o.voidedLine ?? '') : ''}`}
                        >
                          {money(line.quantity * line.unitMinor, bill.currency)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <RoundPayInfo
                  billRound={ownRound}
                  currency={bill.currency}
                  testIdPrefix={`bill-round-${ownRound.roundId}`}
                  i18n={i18n}
                />
              </div>
            );
          })
        )}
        {bill.othersPayableMinor > 0 && (
          <div className={b.row} data-testid="bill-others-line">
            <span>{t('bill.othersLabel')}</span>
            <strong className={b.rowAmount}>{money(bill.othersPayableMinor, bill.currency)}</strong>
          </div>
        )}
        <hr className={b.divider} />
        <div className={b.row} data-testid="bill-own-payable">
          <span>{t('bill.ownPayable')}</span>
          <strong className={b.rowAmount}>{money(bill.ownPayableMinor, bill.currency)}</strong>
        </div>
        <div className={b.dueRow} data-testid="bill-table-payable">
          <span>{upperUi(t('bill.tablePayable'), i18n.ui)}</span>
          <strong className={b.rowAmount}>{money(bill.tablePayableMinor, bill.currency)}</strong>
        </div>
        {bill.heldMinor > 0 && (
          <p className={o.payHint} data-testid="bill-in-progress">
            {t('bill.inProgressTotal', { amount: money(bill.heldMinor, bill.currency) })}
          </p>
        )}
      </section>

      {bill.payments.length > 0 && (
        <section
          className={b.section}
          aria-label={t('bill.paymentsSection')}
          data-testid="bill-payments"
        >
          <h3 className={b.sectionTitle}>{upperUi(t('bill.paymentsSection'), i18n.ui)}</h3>
          <ul className={o.lineList}>
            {bill.payments.map((p) => (
              <li key={p.id} data-testid={`bill-payment-${p.id}`}>
                <div className={b.row}>
                  <span>{t(paymentStateKey(p.state, p.cancelRequested))}</span>
                  <strong className={b.rowAmount}>{money(p.amountMinor, p.currency)}</strong>
                </div>
                {p.refundedMinor > 0 && (
                  <div className={o.payMetaRow} data-testid={`bill-payment-refunded-${p.id}`}>
                    <span>
                      {t('orders.refundedAmount', { amount: money(p.refundedMinor, p.currency) })}
                    </span>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
