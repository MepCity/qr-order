'use client';

import { ChevronRight, MapPin } from 'lucide-react';
import { useState, type RefObject } from 'react';
import type { I18n } from '../i18n';
import type { MenuData } from '../types';
import type { GuestRoundDto } from './guestApi';
import { isWithdrawableState } from './roundPolling';
import { CloseSheetButton } from './ShoppingParts';
import ops from './GuestOps.module.css';
import s from '@qr/guest-theme/Shopping.module.css';

function badgeTone(status: GuestRoundDto['status']): string {
  if (status === 'READY' || status === 'SERVED') return ops.statusReady ?? '';
  if (status === 'REJECTED' || status === 'CANCELLED') return ops.statusBad ?? '';
  return '';
}

export function GuestRoundCard({
  round,
  i18n,
  withdrawBusy,
  onWithdraw,
}: {
  readonly round: GuestRoundDto;
  readonly i18n: I18n;
  readonly withdrawBusy: boolean;
  readonly onWithdraw: (roundId: string) => Promise<void>;
}) {
  const { t, money } = i18n;
  const [confirming, setConfirming] = useState(false);
  const netMinor = Math.max(0, round.totalMinor - round.voidedMinor);
  const roundLabel =
    round.number !== null
      ? t('orders.roundNumber', { number: round.number })
      : t('orders.roundFallback');

  return (
    <article
      className={ops.roundCard}
      data-testid={`guest-round-${round.id}`}
      data-round-status={round.status}
    >
      <div className={ops.roundTop}>
        <strong>{roundLabel}</strong>
        <span
          className={`${ops.statusBadge} ${badgeTone(round.status)}`}
          data-testid={`guest-round-status-${round.id}`}
        >
          {t(`orders.status.${round.status}`)}
        </span>
      </div>

      {round.reason && (
        <p className={ops.reasonText} data-testid={`guest-round-reason-${round.id}`}>
          {t('orders.reason', { reason: round.reason })}
        </p>
      )}

      <ul className={ops.lineList}>
        {round.lines.map((line) => (
          <li key={line.position} className={ops.lineRow}>
            <span className={line.voided ? ops.voidedLine : undefined}>
              {i18n.number(line.quantity)} × {line.name}
              {line.voided ? ` (${t('orders.voidedLine')})` : ''}
            </span>
            <span className={line.voided ? ops.voidedLine : undefined}>
              {money(line.quantity * line.unitMinor, round.currency)}
            </span>
          </li>
        ))}
      </ul>

      <div className={ops.roundTop}>
        <strong>{round.voidedMinor > 0 ? t('orders.netTotal') : t('receipt.total')}</strong>
        <strong data-testid={`guest-round-total-${round.id}`}>
          {money(netMinor, round.currency)}
        </strong>
      </div>

      {isWithdrawableState(round.state) && !confirming && (
        <div>
          <button
            type="button"
            className={ops.secondaryBtn}
            disabled={withdrawBusy}
            onClick={() => setConfirming(true)}
            data-testid={`withdraw-round-${round.id}`}
          >
            {t('orders.withdraw')}
          </button>
        </div>
      )}

      {isWithdrawableState(round.state) && confirming && (
        <div className={ops.confirmBox} role="alertdialog" data-testid="withdraw-confirm-box">
          <span>{t('orders.withdrawConfirm')}</span>
          <div className={ops.actionRow}>
            <button
              type="button"
              className={ops.dangerBtn}
              disabled={withdrawBusy}
              onClick={() => {
                setConfirming(false);
                void onWithdraw(round.id);
              }}
              data-testid="withdraw-confirm-accept"
            >
              {withdrawBusy ? t('orders.withdrawBusy') : t('orders.withdrawAccept')}
            </button>
            <button
              type="button"
              className={ops.secondaryBtn}
              disabled={withdrawBusy}
              onClick={() => setConfirming(false)}
              data-testid="withdraw-confirm-cancel"
            >
              {t('orders.withdrawKeep')}
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

export default function GuestOrdersPanel({
  rounds,
  data,
  busy,
  withdrawBusyId,
  withdrawMessage,
  i18n,
  headingRef,
  onClose,
  onWithdraw,
}: {
  readonly rounds: readonly GuestRoundDto[];
  readonly data: Pick<MenuData, 'point'>;
  readonly busy: boolean;
  readonly withdrawBusyId: string | null;
  readonly withdrawMessage: string | null;
  readonly i18n: I18n;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
  readonly onClose: () => void;
  readonly onWithdraw: (roundId: string) => Promise<void>;
}) {
  const { t } = i18n;
  const ordered = [...rounds].reverse();

  return (
    <>
      <div className={s.top}>
        <h2 id="shopping-title" tabIndex={-1} ref={headingRef}>
          {t('orders.title')}
        </h2>
        <span lang={i18n.locale}>
          <MapPin size={15} />
          {data.point}
        </span>
        <CloseSheetButton busy={busy} i18n={i18n} onClose={onClose} />
      </div>
      <div className={s.scroll} data-scroll="" data-testid="guest-orders-panel">
        {withdrawMessage && (
          <p className={ops.reasonText} role="alert" data-testid="withdraw-message">
            {withdrawMessage}
          </p>
        )}
        {ordered.length === 0 ? (
          <p>{t('orders.empty')}</p>
        ) : (
          ordered.map((round) => (
            <GuestRoundCard
              key={round.id}
              round={round}
              i18n={i18n}
              withdrawBusy={withdrawBusyId === round.id}
              onWithdraw={onWithdraw}
            />
          ))
        )}
      </div>
      <div className={s.footer}>
        <button type="button" className={s.primary} data-testid="back-to-menu" onClick={onClose}>
          {t('bag.backToMenu')}
          <ChevronRight size={17} />
        </button>
      </div>
    </>
  );
}
