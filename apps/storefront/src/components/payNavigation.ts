import type { GuestPaymentDto, PaymentRedirectDto } from './guestPayApi';

/*
 * When and where the guest is sent to the provider. The provider address is taken only from the
 * API's `redirect` (never from the page address). The browser is sent there automatically only
 * right after the start the guest just made on this page; on any later load (back button,
 * reload, a page restored from the back-forward cache) a payment still open asks the guest to
 * continue or to cancel.
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Whether a provider address may be opened: https, or (only in local mode, for the lab's
 * simulator) http on a loopback host. Addresses with credentials are refused.
 */
export function providerUrlAllowed(value: string, localMode: boolean): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  if (parsed.protocol === 'https:') return true;
  return localMode && parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname);
}

/** Extracts a safe redirect instruction from a PENDING payment's redirect payload. */
export function parsePaymentRedirect(raw: unknown, localMode = false): PaymentRedirectDto | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.kind === 'url' && typeof obj.url === 'string' && providerUrlAllowed(obj.url, localMode)) {
    return { kind: 'url', url: obj.url };
  }
  if (
    obj.kind === 'form' &&
    typeof obj.action === 'string' &&
    providerUrlAllowed(obj.action, localMode) &&
    obj.fields &&
    typeof obj.fields === 'object' &&
    !Array.isArray(obj.fields)
  ) {
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj.fields as Record<string, unknown>)) {
      if (typeof v !== 'string') return null;
      fields[k] = v;
    }
    return { kind: 'form', action: obj.action, fields };
  }
  return null;
}

/**
 * What the screen does with a payment snapshot:
 * - `waiting`: CREATED, the provider page is being prepared (cancel possible);
 * - `redirect`: PENDING with a usable address right after this page's own start: go now;
 * - `resume`: PENDING with a usable address on a later load: ask "continue / cancel";
 * - `pending`: PENDING without an address yet (cancel possible);
 * - `refused`: PENDING with an address this page will not open (not https, or a form it cannot
 *   post): said as such, never "being prepared" (cancel possible);
 * - `cancelling`: the guest asked to cancel; poll until the payment ends;
 * - `done`: the payment ended.
 */
export type PaymentPhase =
  'waiting' | 'redirect' | 'resume' | 'pending' | 'refused' | 'cancelling' | 'done';

export function paymentPhase(
  payment: Pick<GuestPaymentDto, 'state' | 'cancelRequested' | 'redirect'>,
  autoNavigate: boolean,
  localMode: boolean,
): PaymentPhase {
  if (payment.state !== 'CREATED' && payment.state !== 'PENDING') return 'done';
  if (payment.cancelRequested) return 'cancelling';
  if (payment.state === 'CREATED') return 'waiting';
  if (payment.redirect === null) return 'pending';
  if (!parsePaymentRedirect(payment.redirect, localMode)) return 'refused';
  return autoNavigate ? 'redirect' : 'resume';
}

/** Navigates the browser to the provider page; no referrer, no QR token in the address. */
export function navigateToProvider(redirect: PaymentRedirectDto): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (redirect.kind === 'url') {
    const link = document.createElement('a');
    link.href = redirect.url;
    link.rel = 'noreferrer';
    link.referrerPolicy = 'no-referrer';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    return;
  }
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = redirect.action;
  form.rel = 'noreferrer';
  form.style.display = 'none';
  for (const [name, value] of Object.entries(redirect.fields)) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
}
