'use client';

import type { Currency, SettlementMethod } from '@qr/domain';
import { useState } from 'react';
import { useI18n } from '../../i18n/context';
import type { RoundDetailDto, VisitDetailDto } from '../../lib/ops-types';
import { paymentStateLabelKey } from '../../lib/payment-helpers';
import type { AdminPaymentDto } from '../../lib/payment-types';
import ui from '../ui.module.css';
import styles from './Operations.module.css';
import type { PendingForceSettle } from './use-checks-actions';
import { VisitDetailDialogs, type VisitDetailDialogState } from './VisitDetailDialogs';
import { VisitRoundCard } from './VisitRoundCard';

export function VisitDetailPanel({
  detail,
  currency,
  pointLabel,
  visitPayments,
  pendingForceSettle,
  canManage,
  canVoid,
  canSettle,
  canRefund,
  busy,
  onCloseVisit,
  onCancelRound,
  onSettleRound,
  onConfirmForceSettle,
  onCancelForceSettle,
  onManualRefund,
}: {
  readonly detail: VisitDetailDto;
  readonly currency: Currency;
  readonly pointLabel: string;
  readonly visitPayments: readonly AdminPaymentDto[];
  readonly pendingForceSettle: PendingForceSettle | null;
  readonly canManage: boolean;
  readonly canVoid: boolean;
  readonly canSettle: boolean;
  readonly canRefund: boolean;
  readonly busy: boolean;
  readonly onCloseVisit: (reason: string | null, force: boolean) => void;
  readonly onCancelRound: (round: RoundDetailDto, reason: string) => void;
  readonly onSettleRound: (
    round: RoundDetailDto,
    method: SettlementMethod,
    reference: string | null,
  ) => void;
  readonly onConfirmForceSettle: () => void;
  readonly onCancelForceSettle: () => void;
  readonly onManualRefund: (
    round: RoundDetailDto,
    method: SettlementMethod,
    amountMinor: number,
    reason: string,
    reference: string | null,
  ) => void;
}) {
  const { i18n } = useI18n();
  const [dialog, setDialog] = useState<VisitDetailDialogState>(null);
  const { visit } = detail;
  const closed = visit.closedAt !== null;
  const payableMinor = detail.payableMinor;
  const refundDebtMinor = detail.refundDebtMinor;
  // The server's words only: held amounts on rounds and the payments' own inProgress flag.
  const hasInProgress =
    detail.rounds.some((r) => r.heldMinor > 0) || visitPayments.some((p) => p.inProgress);

  return (
    <section
      className={`${ui.card} ${ui.stack}`}
      data-testid="visit-detail"
      data-visit-id={visit.id}
    >
      <div className={styles.ticketHeader}>
        <div>
          <h2 className={ui.sectionTitleData}>
            {pointLabel} · <span className={ui.badgeData}>{visit.mode}</span>
            {hasInProgress && (
              <>
                {' '}
                <span
                  className={`${ui.badge} ${ui.badgeWarn}`}
                  data-testid="visit-payment-in-progress"
                >
                  {i18n.t('ops.checks.paymentInProgress')}
                </span>
              </>
            )}
          </h2>
          <div className={ui.muted}>{i18n.dateTime(visit.openedAt)}</div>
        </div>
        {!closed && (
          <div className={ui.inlineActions}>
            {canManage && (
              <button
                type="button"
                className={`${ui.button} ${ui.primary} ${styles.touchBtn}`}
                disabled={busy}
                onClick={() => setDialog({ kind: 'close', force: false })}
                data-testid="close-visit-btn"
              >
                {i18n.t('ops.checks.close')}
              </button>
            )}
            {canVoid && (
              <button
                type="button"
                className={`${ui.button} ${ui.danger} ${styles.touchBtn}`}
                disabled={busy}
                onClick={() => setDialog({ kind: 'close', force: true })}
                data-testid="force-close-visit-btn"
              >
                {i18n.t('ops.checks.forceClose')}
              </button>
            )}
          </div>
        )}
      </div>

      <VisitDetailDialogs
        dialog={dialog}
        pendingForceSettle={pendingForceSettle}
        detail={detail}
        pointLabel={pointLabel}
        busy={busy}
        onClearDialog={() => setDialog(null)}
        onCloseVisit={onCloseVisit}
        onCancelRound={onCancelRound}
        onSettleRound={onSettleRound}
        onConfirmForceSettle={onConfirmForceSettle}
        onCancelForceSettle={onCancelForceSettle}
        onManualRefund={onManualRefund}
      />

      <div className={styles.summaryGrid} data-testid="visit-totals">
        <div className={styles.summaryCell}>
          <div className={ui.muted}>{i18n.t('ops.checks.spend')}</div>
          <strong data-testid="visit-spend">{i18n.money(detail.spendMinor, currency)}</strong>
        </div>
        <div className={styles.summaryCell}>
          <div className={ui.muted}>{i18n.t('ops.checks.payable')}</div>
          <strong data-testid="visit-due">{i18n.money(payableMinor, currency)}</strong>
        </div>
        <div className={styles.summaryCell}>
          <div className={ui.muted}>{i18n.t('ops.checks.refundDebt')}</div>
          <strong data-testid="visit-refund-debt">{i18n.money(refundDebtMinor, currency)}</strong>
        </div>
        <div className={styles.summaryCell}>
          <div className={ui.muted}>{i18n.t('ops.checks.roomCharge')}</div>
          <strong data-testid="visit-room-charge">
            {i18n.money(detail.roomChargeMinor, currency)}
          </strong>
        </div>
      </div>

      {visitPayments.length > 0 && (
        <div data-testid="visit-online-payments">
          <h3 className={ui.subTitle}>{i18n.t('ops.checks.onlinePayments')}</h3>
          <ul className={styles.itemList}>
            {visitPayments.map((p) => (
              <li key={p.id} className={styles.itemTop} data-testid={`visit-payment-${p.id}`}>
                <span>
                  {p.orderCode} ·{' '}
                  <span className={ui.badge}>{i18n.t(paymentStateLabelKey(p.state))}</span>
                  {p.inProgress && (
                    <>
                      {' '}
                      <span
                        className={`${ui.badge} ${ui.badgeWarn}`}
                        data-testid={`visit-payment-in-progress-${p.id}`}
                      >
                        {i18n.t('payments.inProgress')}
                      </span>
                    </>
                  )}
                </span>
                <strong className={styles.amountDisplay}>
                  {i18n.money(
                    p.capturedMinor ?? p.amountMinor,
                    p.capturedMinor !== null ? (p.capturedCurrency ?? p.currency) : p.currency,
                  )}
                </strong>
              </li>
            ))}
          </ul>
        </div>
      )}

      {detail.guests.length > 0 && (
        <div>
          <h3 className={ui.subTitle}>{i18n.t('ops.checks.guests')}</h3>
          <ul className={styles.itemList}>
            {detail.guests.map((g, idx) => (
              <li key={g.guestId} className={styles.itemTop}>
                <span>
                  {i18n.t('ops.checks.guestLabel', { index: idx + 1 })} ·{' '}
                  {i18n.t('ops.checks.guestRounds', { count: g.rounds })}
                </span>
                <strong className={styles.amountDisplay}>
                  {i18n.money(g.spendMinor, currency)}
                </strong>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className={ui.stack}>
        <h3 className={ui.subTitle}>{i18n.t('ops.checks.rounds')}</h3>
        {detail.rounds.map((round) => (
          <VisitRoundCard
            key={round.id}
            round={round}
            canSettle={canSettle}
            canVoid={canVoid}
            canRefund={canRefund}
            busy={busy}
            onSettle={(r) => setDialog({ kind: 'settle-round', round: r })}
            onCancel={(r) => setDialog({ kind: 'cancel-round', round: r })}
            onManualRefund={(r) => setDialog({ kind: 'manual-refund', round: r })}
          />
        ))}
      </div>
    </section>
  );
}
