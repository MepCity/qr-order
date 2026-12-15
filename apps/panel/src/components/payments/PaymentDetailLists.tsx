'use client';

import { useI18n } from '../../i18n/context';
import {
  findingKindLabelKey,
  findingNeedsResolution,
  refundStateLabelKey,
} from '../../lib/payment-helpers';
import type { AdminPaymentDetailDto, AdminRefundDto } from '../../lib/payment-types';
import styles from '../operations/Operations.module.css';
import ui from '../ui.module.css';
import { useRoundText } from './round-text';

/** Shares, holds, refunds and findings of one payment, as the detail answer lists them. */
export function PaymentDetailLists({
  payment,
  canResolve,
  busy,
  onResolve,
}: {
  readonly payment: AdminPaymentDetailDto;
  readonly canResolve: boolean;
  readonly busy: boolean;
  readonly onResolve: (refund: AdminRefundDto) => void;
}) {
  const { i18n } = useI18n();
  const roundText = useRoundText();
  const unknownRefund = (refundId: string) =>
    payment.refunds.find((r) => r.id === refundId && r.state === 'UNKNOWN') ?? null;

  return (
    <>
      <div>
        <h3 className={ui.subTitle}>{i18n.t('payments.sharesTitle')}</h3>
        {payment.shares.length === 0 ? (
          <p className={ui.muted}>{i18n.t('payments.sharesEmpty')}</p>
        ) : (
          <ul className={styles.itemList} data-testid="payment-shares">
            {payment.shares.map((sh) => (
              <li key={sh.roundId} className={styles.itemTop}>
                <span>{roundText(sh.roundId, sh.roundNumber)}</span>
                <strong>{i18n.money(sh.amountMinor, payment.currency)}</strong>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h3 className={ui.subTitle}>{i18n.t('payments.holdsTitle')}</h3>
        {payment.holds.length === 0 ? (
          <p className={ui.muted}>{i18n.t('payments.holdsEmpty')}</p>
        ) : (
          <ul className={styles.itemList} data-testid="payment-holds">
            {payment.holds.map((h) => (
              <li key={h.roundId} className={styles.itemTop}>
                <span>
                  {roundText(h.roundId, h.roundNumber)} ·{' '}
                  {i18n.t(h.released ? 'payments.holdReleased' : 'payments.holdActive')}
                </span>
                <strong>{i18n.money(h.amountMinor, payment.currency)}</strong>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h3 className={ui.subTitle}>{i18n.t('payments.refundsTitle')}</h3>
        {payment.refunds.length === 0 ? (
          <p className={ui.muted}>{i18n.t('payments.refundsEmpty')}</p>
        ) : (
          <ul className={styles.itemList} data-testid="payment-refunds">
            {payment.refunds.map((ref) => (
              <li key={ref.id} className={styles.itemTop} data-testid={`payment-refund-${ref.id}`}>
                <div>
                  <span className={ui.badge}>{i18n.t(refundStateLabelKey(ref.state))}</span>{' '}
                  <strong>{i18n.money(ref.amountMinor, ref.currency)}</strong>
                  {ref.reason && <span className={ui.muted}> · {ref.reason}</span>}
                </div>
                {canResolve && ref.state === 'UNKNOWN' && (
                  <button
                    type="button"
                    className={`${ui.button} ${ui.smallBtn}`}
                    disabled={busy}
                    onClick={() => onResolve(ref)}
                    data-testid={`resolve-refund-btn-${ref.id}`}
                  >
                    {i18n.t('payments.resolveBtn')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h3 className={ui.subTitle}>{i18n.t('payments.findingsTitle')}</h3>
        {payment.findings.length === 0 ? (
          <p className={ui.muted}>{i18n.t('payments.findingsEmpty')}</p>
        ) : (
          <ul className={styles.itemList} data-testid="payment-findings">
            {payment.findings.map((f) => {
              const refund = findingNeedsResolution(f) ? unknownRefund(f.refundId) : null;
              return (
                <li
                  key={f.id}
                  className={styles.itemTop}
                  data-testid={`payment-finding-${f.id}`}
                  data-finding-kind={f.kind}
                >
                  <span className={`${ui.badge} ${ui.badgeWarn}`}>
                    {i18n.t(findingKindLabelKey(f.kind))}
                  </span>
                  <span className={ui.inlineActions}>
                    <span className={ui.muted}>{i18n.dateTime(f.createdAt)}</span>
                    {canResolve && refund && (
                      <button
                        type="button"
                        className={`${ui.button} ${ui.smallBtn}`}
                        disabled={busy}
                        onClick={() => onResolve(refund)}
                        data-testid={`finding-resolve-btn-${f.id}`}
                      >
                        {i18n.t('payments.resolveBtn')}
                      </button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
