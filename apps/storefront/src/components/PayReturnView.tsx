'use client';

import type { PaymentState } from '@qr/domain';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createI18n } from '../i18n';
import type { MessageKey } from '../i18n/messages';
import { upperUi } from '../i18n/uppercase';
import { ApiError, readCart } from './cart';
import { fetchPayReturn, type PayReturnStateDto } from './guestPayApi';
import { BackoffPoller, paymentStateKey } from './payLogic';
import {
  clearPayAttempt,
  markPrepaidRestorePrompt,
  purgeExpiredPayReturns,
  readPayReturnSession,
  type StoredPayReturn,
} from './payStorage';
import s from '@qr/guest-theme/PayReturn.module.css';

const TERMINAL_STATES = new Set<PaymentState>(['CAPTURED', 'FAILED', 'EXPIRED', 'CANCELLED']);
const FAILED_PREPAID_STATES = new Set<PaymentState>(['FAILED', 'EXPIRED', 'CANCELLED']);
const SLOW_CHECK_MS = 120_000;

function titleKeyFor(state: PaymentState): MessageKey {
  switch (state) {
    case 'CAPTURED':
      return 'payReturn.capturedTitle';
    case 'FAILED':
      return 'payReturn.failedTitle';
    case 'EXPIRED':
      return 'payReturn.expiredTitle';
    case 'CANCELLED':
      return 'payReturn.cancelledTitle';
    case 'CREATED':
    case 'PENDING':
      return 'payReturn.checkingTitle';
  }
}

function bodyKeyFor(state: PaymentState, slow: boolean): MessageKey {
  switch (state) {
    case 'CAPTURED':
      return 'payReturn.capturedBody';
    case 'FAILED':
      return 'payReturn.failedBody';
    case 'EXPIRED':
      return 'payReturn.expiredBody';
    case 'CANCELLED':
      return 'payReturn.cancelledBody';
    case 'CREATED':
    case 'PENDING':
      return slow ? 'payReturn.checkingSlow' : 'payReturn.checkingBody';
  }
}

export default function PayReturnView({
  returnCode,
  ui,
}: {
  readonly returnCode: string;
  readonly ui: string;
}) {
  const [data, setData] = useState<PayReturnStateDto | null>(null);
  const [slow, setSlow] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [session, setSession] = useState<StoredPayReturn | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const fellBackRef = useRef(false);

  const i18n = useMemo(() => createI18n(ui, data?.currency ?? 'XXX'), [ui, data?.currency]);
  const { t, money } = i18n;

  useEffect(() => {
    purgeExpiredPayReturns();
    const entry = readPayReturnSession(returnCode);
    const cart = entry ? readCart(entry.slot) : null;
    if (entry && cart?.token) {
      setSession(entry);
      setSessionToken(cart.token);
    } else {
      setSession(null);
      setSessionToken(null);
    }
    fellBackRef.current = false;
    setSessionReady(true);
  }, [returnCode]);

  const startPoll = useCallback(() => {
    setNotFound(false);
    setLoadFailed(false);
    setSlow(false);
    const activeSession =
      session && sessionToken ? { token: sessionToken, qrToken: session.qrToken } : null;
    const poller = new BackoffPoller<PayReturnStateDto>({
      fetch: (etag, signal) => fetchPayReturn(returnCode, activeSession, etag, signal),
      onData: (next) => {
        setData(next);
        setLoadFailed(false);
        if (TERMINAL_STATES.has(next.state) && session) {
          clearPayAttempt(session.slot);
          if (session.prepaidRoundId && FAILED_PREPAID_STATES.has(next.state)) {
            markPrepaidRestorePrompt(session.slot, session.prepaidRoundId);
          }
        }
      },
      isDone: (next) => TERMINAL_STATES.has(next.state),
      timeoutMs: SLOW_CHECK_MS,
      onTimeout: () => setSlow(true),
      onError: (err) => {
        if (
          err instanceof ApiError &&
          activeSession &&
          (err.status === 401 || err.status === 404)
        ) {
          if (!fellBackRef.current) {
            fellBackRef.current = true;
            setSession(null);
            setSessionToken(null);
            return true;
          }
        }
        if (err instanceof ApiError && err.status === 404) {
          setNotFound(true);
          return true;
        }
        setLoadFailed(true);
        return false;
      },
    });
    poller.start();
    return () => poller.dispose();
  }, [returnCode, session, sessionToken]);

  useEffect(() => {
    if (!sessionReady) return;
    return startPoll();
  }, [sessionReady, retryCount, startPoll]);

  const state: PaymentState = data?.state ?? 'PENDING';
  const badgeTone =
    state === 'CAPTURED'
      ? s.badgePaid
      : state === 'FAILED' || state === 'EXPIRED' || state === 'CANCELLED'
        ? s.badgeBad
        : '';

  return (
    <main className={s.shell} lang={ui} data-testid="pay-return-page">
      <div className={s.topBar} aria-hidden="true" />
      <section
        className={s.content}
        aria-live="polite"
        data-payment-state={data?.state ?? 'CHECKING'}
      >
        {notFound ? (
          <>
            <h1 className={s.title} data-testid="pay-return-title">
              {upperUi(t('payReturn.notFoundTitle'), ui)}
            </h1>
            <p className={s.body}>{t('payReturn.notFoundBody')}</p>
            <p className={s.hint} data-testid="pay-return-rescan-hint">
              {t('payReturn.rescanHint')}
            </p>
          </>
        ) : (
          <>
            <span className={`${s.badge} ${badgeTone ?? ''}`} data-testid="pay-return-badge">
              {upperUi(t(paymentStateKey(state)), ui)}
            </span>
            <h1 className={s.title} data-testid="pay-return-title">
              {upperUi(t(titleKeyFor(state)), ui)}
            </h1>
            <p className={s.body} data-testid="pay-return-body">
              {t(bodyKeyFor(state, slow))}
            </p>
            {data && (
              <div className={s.amountRow} data-testid="pay-return-amount">
                <span className={s.amountLabel}>{t('payReturn.amountLabel')}</span>
                <strong className={s.amountValue}>{money(data.amountMinor, data.currency)}</strong>
              </div>
            )}
            {loadFailed && !data && (
              <div className={s.errorBox} role="alert" data-testid="pay-return-error">
                <p className={s.body}>{t('payReturn.errorBody')}</p>
                <button
                  type="button"
                  className={s.secondaryBtn}
                  onClick={() => setRetryCount((c) => c + 1)}
                  data-testid="pay-return-retry"
                >
                  {upperUi(t('action.retry'), ui)}
                </button>
              </div>
            )}
            {session ? (
              <div className={s.actions}>
                <a
                  href={`/q/${encodeURIComponent(session.qrToken)}`}
                  className={s.primaryLink}
                  rel="noreferrer"
                  referrerPolicy="no-referrer"
                  data-testid="pay-return-back-to-menu"
                >
                  {upperUi(t('payReturn.backToMenu'), ui)}
                </a>
              </div>
            ) : (
              <p className={s.hint} data-testid="pay-return-rescan-hint">
                {t('payReturn.rescanHint')}
              </p>
            )}
          </>
        )}
      </section>
    </main>
  );
}
