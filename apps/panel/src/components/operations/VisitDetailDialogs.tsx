'use client';

import type { SettlementMethod } from '@qr/domain';
import { useI18n } from '../../i18n/context';
import type { RoundDetailDto, VisitDetailDto } from '../../lib/ops-types';
import { ForceSettleDialog } from './ForceSettleDialog';
import { ManualRefundDialog } from './ManualRefundDialog';
import { ReasonDialog } from './ReasonDialog';
import { SettleRoundDialog } from './SettleRoundDialog';
import type { PendingForceSettle } from './use-checks-actions';
import { settleButtonId } from './VisitRoundCard';

export type VisitDetailDialogState =
  | null
  | { readonly kind: 'close'; readonly force: boolean }
  | { readonly kind: 'cancel-round'; readonly round: RoundDetailDto }
  | { readonly kind: 'settle-round'; readonly round: RoundDetailDto }
  | { readonly kind: 'manual-refund'; readonly round: RoundDetailDto };

export function VisitDetailDialogs({
  dialog,
  pendingForceSettle,
  detail,
  pointLabel,
  busy,
  onClearDialog,
  onCloseVisit,
  onCancelRound,
  onSettleRound,
  onConfirmForceSettle,
  onCancelForceSettle,
  onManualRefund,
}: {
  readonly dialog: VisitDetailDialogState;
  readonly pendingForceSettle: PendingForceSettle | null;
  readonly detail: VisitDetailDto;
  readonly pointLabel: string;
  readonly busy: boolean;
  readonly onClearDialog: () => void;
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

  return (
    <>
      {pendingForceSettle && (
        <ForceSettleDialog
          returnFocusId={settleButtonId(pendingForceSettle.round.id)}
          pointLabel={pointLabel}
          roundNumber={pendingForceSettle.round.number}
          amountMinor={pendingForceSettle.round.payableMinor}
          currency={pendingForceSettle.round.currency}
          pending={busy}
          onConfirm={onConfirmForceSettle}
          onCancel={onCancelForceSettle}
        />
      )}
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
            onClearDialog();
            onCloseVisit(reason || null, force);
          }}
          onCancel={onClearDialog}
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
            onClearDialog();
            onCancelRound(target, reason);
          }}
          onCancel={onClearDialog}
        />
      )}
      {dialog?.kind === 'settle-round' && (
        <SettleRoundDialog
          roundNumber={dialog.round.number}
          amountMinor={dialog.round.payableMinor}
          currency={dialog.round.currency}
          pending={busy}
          onSubmit={(method, reference) => {
            const target = dialog.round;
            onClearDialog();
            onSettleRound(target, method, reference);
          }}
          onCancel={onClearDialog}
        />
      )}
      {dialog?.kind === 'manual-refund' && (
        <ManualRefundDialog
          pointLabel={pointLabel}
          maxMinor={dialog.round.refundDebtMinor}
          currency={dialog.round.currency}
          pending={busy}
          onSubmit={(method, amountMinor, reason, reference) => {
            const target = dialog.round;
            onClearDialog();
            onManualRefund(target, method, amountMinor, reason, reference);
          }}
          onCancel={onClearDialog}
        />
      )}
    </>
  );
}
