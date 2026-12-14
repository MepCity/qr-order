'use client';

import type { I18n } from '../i18n';
import type { GuestRoundDto } from './guestApi';
import type { GuestBillDto } from './guestPayApi';
import { paymentStateKey } from './payLogic';
import { RoundPayInfo } from './RoundPayInfo';
import ops from './GuestOps.module.css';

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
      <section className={ops.roundCard} aria-label={t('bill.ownSection')}>
        <strong>{t('bill.ownSection')}</strong>
        {bill.own.length === 0 ? (
          <p className={ops.payHint}>{t('bill.ownEmpty')}</p>
        ) : (
          bill.own.map((ownRound) => {
            const full = roundById.get(ownRound.roundId);
            return (
              <div key={ownRound.roundId} className={ops.billRoundBlock}>
                <div className={ops.lineRow}>
                  <strong>
                    {ownRound.number !== null
                      ? t('orders.roundNumber', { number: ownRound.number })
                      : t('orders.roundFallback')}
                  </strong>
                  <strong>{money(ownRound.totalMinor, bill.currency)}</strong>
                </div>
                {full && (
                  <ul className={ops.lineList}>
                    {full.lines.map((line) => (
                      <li key={line.position} className={ops.lineRow}>
                        <span className={line.voided ? ops.voidedLine : undefined}>
                          {i18n.number(line.quantity)} × {line.name}
                        </span>
                        <span className={line.voided ? ops.voidedLine : undefined}>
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
          <div className={ops.lineRow} data-testid="bill-others-line">
            <span>{t('bill.othersLabel')}</span>
            <strong>{money(bill.othersPayableMinor, bill.currency)}</strong>
          </div>
        )}
        <hr className={ops.payDivider} />
        <div className={ops.lineRow} data-testid="bill-own-payable">
          <span>{t('bill.ownPayable')}</span>
          <strong>{money(bill.ownPayableMinor, bill.currency)}</strong>
        </div>
        <div className={ops.lineRow} data-testid="bill-table-payable">
          <strong>{t('bill.tablePayable')}</strong>
          <strong>{money(bill.tablePayableMinor, bill.currency)}</strong>
        </div>
        {bill.heldMinor > 0 && (
          <p className={ops.payHint} data-testid="bill-in-progress">
            {t('bill.inProgressTotal', { amount: money(bill.heldMinor, bill.currency) })}
          </p>
        )}
      </section>

      {bill.payments.length > 0 && (
        <section
          className={ops.roundCard}
          aria-label={t('bill.paymentsSection')}
          data-testid="bill-payments"
        >
          <strong>{t('bill.paymentsSection')}</strong>
          <ul className={ops.lineList}>
            {bill.payments.map((p) => (
              <li key={p.id} data-testid={`bill-payment-${p.id}`}>
                <div className={ops.lineRow}>
                  <span>{t(paymentStateKey(p.state, p.cancelRequested))}</span>
                  <strong>{money(p.amountMinor, p.currency)}</strong>
                </div>
                {p.refundedMinor > 0 && (
                  <div className={ops.payMetaRow} data-testid={`bill-payment-refunded-${p.id}`}>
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
