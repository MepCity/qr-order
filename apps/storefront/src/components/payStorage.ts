import type { PaymentScope } from '@qr/domain';
import { REQUEST_KEY } from './cart';

const ATTEMPT_PREFIX = 'qr:pay-attempt:v1:';
const RETURN_PREFIX = 'qr:pay-return:v1:';
const RESTORE_PREFIX = 'qr:pay-restore:v1:';
const RETURN_TTL_MS = 4 * 60 * 60 * 1000;
const RETURN_CODE_RE = /^[A-Za-z0-9_-]{43}$/;

export interface StoredPayAttempt {
  readonly key: string;
  readonly scope: PaymentScope;
  readonly roundId: string | null;
  readonly amountMinor: number | null;
  /** Whether the start asked for exactly the scope's whole available amount. */
  readonly exact: boolean;
  readonly paymentId: string | null;
  readonly createdAt: number;
}

export interface StoredPayReturn {
  readonly qrToken: string;
  readonly slot: string;
  readonly expiresAt: number;
  readonly prepaidRoundId: string | null;
}

function session(): Storage | undefined {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : undefined;
  } catch {
    return undefined;
  }
}

export function readPayAttempt(slot: string): StoredPayAttempt | null {
  const store = session();
  if (!store) return null;
  try {
    const raw = store.getItem(ATTEMPT_PREFIX + slot);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<StoredPayAttempt>;
    if (
      typeof v.key !== 'string' ||
      !REQUEST_KEY.test(v.key) ||
      (v.scope !== 'OWN' && v.scope !== 'TABLE' && v.scope !== 'ROUND') ||
      (v.roundId !== null && typeof v.roundId !== 'string') ||
      (v.amountMinor !== null &&
        (typeof v.amountMinor !== 'number' ||
          !Number.isSafeInteger(v.amountMinor) ||
          v.amountMinor <= 0)) ||
      (v.exact !== undefined && typeof v.exact !== 'boolean') ||
      (v.paymentId !== null && typeof v.paymentId !== 'string') ||
      typeof v.createdAt !== 'number'
    ) {
      store.removeItem(ATTEMPT_PREFIX + slot);
      return null;
    }
    return {
      key: v.key,
      scope: v.scope,
      roundId: v.roundId,
      amountMinor: v.amountMinor,
      exact: v.exact === true,
      paymentId: v.paymentId,
      createdAt: v.createdAt,
    };
  } catch {
    return null;
  }
}

export function savePayAttempt(slot: string, attempt: StoredPayAttempt): void {
  const store = session();
  if (!store) return;
  try {
    store.setItem(ATTEMPT_PREFIX + slot, JSON.stringify(attempt));
  } catch {}
}

export function clearPayAttempt(slot: string): void {
  const store = session();
  if (!store) return;
  try {
    store.removeItem(ATTEMPT_PREFIX + slot);
  } catch {}
}

export function samePayIntent(
  attempt: StoredPayAttempt,
  intent: {
    readonly scope: PaymentScope;
    readonly roundId: string | null;
    readonly amountMinor: number | null;
    readonly exact: boolean;
  },
): boolean {
  return (
    attempt.scope === intent.scope &&
    attempt.roundId === intent.roundId &&
    attempt.amountMinor === intent.amountMinor &&
    attempt.exact === intent.exact
  );
}

/** Saves a tab-scoped session link for /odeme/[code] (never in localStorage or the URL). */
export function savePayReturnSession(
  returnCode: string,
  entry: Omit<StoredPayReturn, 'expiresAt'>,
  now = Date.now(),
): void {
  const store = session();
  if (!store || !RETURN_CODE_RE.test(returnCode)) return;
  purgeExpiredPayReturns(now, store);
  const record: StoredPayReturn = {
    qrToken: entry.qrToken,
    slot: entry.slot,
    prepaidRoundId: entry.prepaidRoundId,
    expiresAt: now + RETURN_TTL_MS,
  };
  try {
    store.setItem(RETURN_PREFIX + returnCode, JSON.stringify(record));
  } catch {}
}

export function readPayReturnSession(returnCode: string, now = Date.now()): StoredPayReturn | null {
  const store = session();
  if (!store || !RETURN_CODE_RE.test(returnCode)) return null;
  try {
    const raw = store.getItem(RETURN_PREFIX + returnCode);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<StoredPayReturn>;
    if (
      typeof v.qrToken !== 'string' ||
      !v.qrToken ||
      typeof v.slot !== 'string' ||
      !v.slot ||
      typeof v.expiresAt !== 'number' ||
      v.expiresAt <= now
    ) {
      store.removeItem(RETURN_PREFIX + returnCode);
      return null;
    }
    return {
      qrToken: v.qrToken,
      slot: v.slot,
      expiresAt: v.expiresAt,
      prepaidRoundId: typeof v.prepaidRoundId === 'string' ? v.prepaidRoundId : null,
    };
  } catch {
    return null;
  }
}

export function purgeExpiredPayReturns(now = Date.now(), store = session()): void {
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k?.startsWith(RETURN_PREFIX)) keys.push(k);
    }
    for (const k of keys) {
      const raw = store.getItem(k);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as { expiresAt?: unknown };
        if (typeof parsed.expiresAt !== 'number' || parsed.expiresAt <= now) {
          store.removeItem(k);
        }
      } catch {
        store.removeItem(k);
      }
    }
  } catch {}
}

export function markPrepaidRestorePrompt(slot: string, roundId: string): void {
  const store = session();
  if (!store) return;
  try {
    store.setItem(RESTORE_PREFIX + slot, roundId);
  } catch {}
}

export function consumePrepaidRestorePrompt(slot: string): string | null {
  const store = session();
  if (!store) return null;
  try {
    const value = store.getItem(RESTORE_PREFIX + slot);
    if (value) store.removeItem(RESTORE_PREFIX + slot);
    return value;
  } catch {
    return null;
  }
}

/** Whether the return page asked to offer restoring this receipt (consumes the request). */
export function restorePrompted(slot: string, receiptId: string | undefined): boolean {
  const roundId = consumePrepaidRestorePrompt(slot);
  return roundId !== null && roundId === receiptId;
}
