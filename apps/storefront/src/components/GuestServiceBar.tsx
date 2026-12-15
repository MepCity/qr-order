'use client';

import type { CallKind } from '@qr/domain';
import { Bell, ReceiptText } from 'lucide-react';
import type { I18n } from '../i18n';
import type { WaiterCallState } from './useWaiterCall';
import s from '@qr/guest-theme/Service.module.css';

const KINDS: readonly {
  readonly kind: CallKind;
  readonly labelKey: 'call.waiter' | 'call.bill';
  readonly testId: string;
}[] = [
  { kind: 'WAITER', labelKey: 'call.waiter', testId: 'call-waiter-btn' },
  { kind: 'BILL', labelKey: 'call.bill', testId: 'call-bill-btn' },
];

export function GuestServiceBar({
  enabled,
  state,
  i18n,
}: {
  readonly enabled: boolean;
  readonly state: WaiterCallState;
  readonly i18n: I18n;
}) {
  if (!enabled) return null;
  const { t } = i18n;

  return (
    <div className={s.serviceStrip} data-testid="service-call-bar" lang={i18n.ui}>
      {KINDS.map(({ kind, labelKey, testId }) => {
        const active = state.calls[kind];
        const busy = state.busyKind === kind;
        const Icon = kind === 'WAITER' ? Bell : ReceiptText;
        if (active && (active.state === 'OPEN' || active.state === 'ACKNOWLEDGED')) {
          return (
            <span
              key={kind}
              className={s.callChip}
              data-testid={`call-status-${kind}`}
              data-call-state={active.state}
              role="status"
            >
              <Icon size={16} aria-hidden="true" />
              <span>
                {t(labelKey)}: <strong>{t(`call.state.${active.state}`)}</strong>
              </span>
              {active.state === 'OPEN' && (
                <button
                  type="button"
                  className={s.callWithdrawBtn}
                  disabled={state.busyKind !== null}
                  onClick={() => void state.withdrawCall(kind)}
                  data-testid={`withdraw-call-${kind}`}
                >
                  {t('call.withdraw')}
                </button>
              )}
            </span>
          );
        }
        return (
          <button
            key={kind}
            type="button"
            className={s.serviceBtn}
            disabled={state.busyKind !== null}
            onClick={() => void state.callStaff(kind)}
            data-testid={testId}
          >
            <Icon size={16} aria-hidden="true" />
            <span>{busy ? t('call.sending') : t(labelKey)}</span>
          </button>
        );
      })}
      {state.notice && (
        <p className={s.callNotice} role="alert" data-testid="call-notice">
          {state.notice}
        </p>
      )}
    </div>
  );
}
