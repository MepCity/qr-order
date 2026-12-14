'use client';

import type { Currency, SettlementMethod } from '@qr/domain';
import { useState } from 'react';
import { useI18n } from '../../i18n/context';
import type { RoundDetailDto, VisitDetailDto } from '../../lib/ops-types';
import ui from '../ui.module.css';
import styles from './Operations.module.css';
import { ReasonDialog } from './ReasonDialog';
import { SettleRoundDialog } from './SettleRoundDialog';
import { VisitRoundCard } from './VisitRoundCard';

type DetailDialog =
  | null
  | { readonly kind: 'close'; readonly force: boolean }
  | { readonly kind: 'cancel-round'; readonly round: RoundDetailDto }
  | { readonly kind: 'settle-round'; readonly round: RoundDetailDto };

export function VisitDetailPanel({
  detail,
  currency,
  pointLabel,
  canManage,
  canVoid,
  canSettle,
  busy,
  onCloseVisit,
  onCancelRound,
  onSettleRound,
}: {
  readonly detail: VisitDetailDto;
  readonly currency: Currency;
  readonly pointLabel: string;
  readonly canManage: boolean;
  readonly canVoid: boolean;
  readonly canSettle: boolean;
  readonly busy: boolean;
  readonly onCloseVisit: (reason: string | null, force: boolean) => void;
  readonly onCancelRound: (round: RoundDetailDto, reason: string) => void;
  readonly onSettleRound: (
    round: RoundDetailDto,
    method: SettlementMethod,
    reference: string | null,
  ) => void;
}) {
  const { i18n } = useI18n();
  const [dialog, setDialog] = useState<DetailDialog>(null);
  const { visit } = detail;
  const closed = visit.closedAt !== null;

  return (
    <section
      className={`${ui.card} ${ui.stack}`}
      data-testid="visit-detail"
      data-visit-id={visit.id}
    >
      <div className={styles.ticketHeader}>
        <div>
          <h2 className={ui.sectionTitle}>
            {pointLabel} · <span className={ui.badge}>{visit.mode}</span>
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

      {dialog?.kind === 'close' && (
        <ReasonDialog
          title={i18n.t(dialog.force ? 'ops.checks.forceCloseTitle' : 'ops.checks.closeTitle')}
          target={i18n.t('ops.checks.closeTarget', {
            point: pointLabel,
            count: detail.rounds.length,
          })}
          body={
            dialog.force || detail.dueMinor !== 0
              ? i18n.t(dialog.force ? 'ops.checks.forceCloseHint' : 'ops.checks.closeUnpaidHint')
              : ''
          }
          confirmLabel={i18n.t(dialog.force ? 'ops.checks.forceClose' : 'ops.checks.close')}
          required={dialog.force || detail.dueMinor !== 0}
          pending={busy}
          onSubmit={(reason) => {
            const force = dialog.force;
            setDialog(null);
            onCloseVisit(reason || null, force);
          }}
          onCancel={() => setDialog(null)}
        />
      )}

      {dialog?.kind === 'cancel-round' && (
        <ReasonDialog
          title={i18n.t('ops.checks.cancelRoundTitle')}
          body={i18n.t('ops.checks.cancelRoundBody')}
          confirmLabel={i18n.t('ops.checks.cancelRound')}
          pending={busy}
          onSubmit={(reason) => {
            const target = dialog.round;
            setDialog(null);
            onCancelRound(target, reason);
          }}
          onCancel={() => setDialog(null)}
        />
      )}

      {dialog?.kind === 'settle-round' && (
        <SettleRoundDialog
          roundNumber={dialog.round.number}
          amountMinor={dialog.round.dueMinor}
          currency={dialog.round.currency}
          pending={busy}
          onSubmit={(method, reference) => {
            const target = dialog.round;
            setDialog(null);
            onSettleRound(target, method, reference);
          }}
          onCancel={() => setDialog(null)}
        />
      )}

      <div className={styles.summaryGrid} data-testid="visit-totals">
        <div className={styles.summaryCell}>
          <div className={ui.muted}>{i18n.t('ops.checks.spend')}</div>
          <strong data-testid="visit-spend">{i18n.money(detail.spendMinor, currency)}</strong>
        </div>
        <div className={styles.summaryCell}>
          <div className={ui.muted}>{i18n.t('ops.checks.due')}</div>
          <strong data-testid="visit-due">{i18n.money(detail.dueMinor, currency)}</strong>
        </div>
        <div className={styles.summaryCell}>
          <div className={ui.muted}>{i18n.t('ops.checks.roomCharge')}</div>
          <strong data-testid="visit-room-charge">
            {i18n.money(detail.roomChargeMinor, currency)}
          </strong>
        </div>
      </div>

      {detail.guests.length > 0 && (
        <div>
          <h3>{i18n.t('ops.checks.guests')}</h3>
          <ul className={styles.itemList}>
            {detail.guests.map((g, idx) => (
              <li key={g.guestId} className={styles.itemTop}>
                <span>
                  {i18n.t('ops.checks.guestLabel', { index: idx + 1 })} ·{' '}
                  {i18n.t('ops.checks.guestRounds', { count: g.rounds })}
                </span>
                <strong>{i18n.money(g.spendMinor, currency)}</strong>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className={ui.stack}>
        <h3>{i18n.t('ops.checks.rounds')}</h3>
        {detail.rounds.map((round) => (
          <VisitRoundCard
            key={round.id}
            round={round}
            canSettle={canSettle}
            canVoid={canVoid}
            busy={busy}
            onSettle={(r) => setDialog({ kind: 'settle-round', round: r })}
            onCancel={(r) => setDialog({ kind: 'cancel-round', round: r })}
          />
        ))}
      </div>
    </section>
  );
}
