import type { PaymentScope, PaymentState } from '@qr/domain';
import { parseGuestError } from './guestApi';

export const GUEST_BUYER_FIELDS = [
  'name',
  'surname',
  'email',
  'phone',
  'identityNumber',
  'address',
  'city',
  'country',
] as const;

export type GuestBuyerField = (typeof GUEST_BUYER_FIELDS)[number];

export type PaymentRedirectDto =
  | { readonly kind: 'url'; readonly url: string }
  | {
      readonly kind: 'form';
      readonly action: string;
      readonly fields: Readonly<Record<string, string>>;
    };

export interface GuestPaymentDto {
  readonly id: string;
  readonly version: number;
  readonly state: PaymentState;
  readonly scope: PaymentScope;
  readonly roundId: string | null;
  readonly amountMinor: number;
  readonly currency: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly returnCode: string;
  readonly redirect: PaymentRedirectDto | Readonly<Record<string, unknown>> | null;
  readonly cancelRequested: boolean;
}

export interface GuestBillRoundDto {
  readonly roundId: string;
  readonly number: number | null;
  readonly state: string;
  readonly totalMinor: number;
  readonly payableMinor: number;
  readonly availableMinor: number;
  /** Refunds sent back to this round (not FAILED). */
  readonly refundedMinor: number;
}

/** One of the guest's own payments in the bill: a payment plus its SUCCEEDED refunds. */
export interface GuestBillPaymentDto extends GuestPaymentDto {
  readonly refundedMinor: number;
}

export interface GuestBillDto {
  readonly currency: string;
  readonly online: boolean;
  readonly buyerFields: readonly GuestBuyerField[];
  readonly minAmountMinor: number;
  readonly own: readonly GuestBillRoundDto[];
  /** What is owed (informational); never the amount of a pay choice. */
  readonly ownPayableMinor: number;
  readonly othersPayableMinor: number;
  readonly tablePayableMinor: number;
  readonly heldMinor: number;
  /** What scope OWN accepts right now (payable less holds of payments in progress). */
  readonly ownAvailableMinor: number;
  /** What scope TABLE accepts right now. */
  readonly tableAvailableMinor: number;
  /** Bounds of a partial TABLE payment right now (both 0 when nothing can be paid). */
  readonly customMinMinor: number;
  readonly customMaxMinor: number;
  readonly payments: readonly GuestBillPaymentDto[];
}

export interface PayReturnStateDto {
  readonly id?: string;
  readonly version: number;
  readonly state: PaymentState;
  readonly amountMinor: number;
  readonly currency: string;
  readonly createdAt?: string;
  readonly expiresAt: string;
  readonly cancelRequested?: boolean;
}

export interface StartPaymentRequest {
  readonly scope: PaymentScope;
  readonly roundId?: string;
  readonly amountMinor?: number;
  /** The amount must be the scope's whole available amount right now, else 409 AMOUNT_CHANGED. */
  readonly exact?: boolean;
  readonly buyer?: Readonly<Partial<Record<GuestBuyerField, string>>>;
  readonly buyerConsent?: boolean;
}

export type ConditionalFetch<T> =
  | { readonly notModified: true }
  | { readonly notModified: false; readonly etag: string | null; readonly data: T };

export async function fetchGuestBill(
  code: string,
  token: string,
  etag: string | null,
  signal?: AbortSignal,
): Promise<ConditionalFetch<GuestBillDto>> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: 'Bearer ' + token,
  };
  if (etag) headers['If-None-Match'] = etag;
  const response = await fetch(`/api/v1/q/${encodeURIComponent(code)}/bill`, {
    method: 'GET',
    headers,
    cache: 'no-store',
    signal: signal ?? AbortSignal.timeout(15_000),
  });
  if (response.status === 304) return { notModified: true };
  if (!response.ok) throw await parseGuestError(response);
  return {
    notModified: false,
    etag: response.headers.get('etag'),
    data: (await response.json()) as GuestBillDto,
  };
}

export async function startGuestPayment(
  code: string,
  token: string,
  idempotencyKey: string,
  body: StartPaymentRequest,
  signal?: AbortSignal,
): Promise<GuestPaymentDto> {
  const response = await fetch(`/api/v1/q/${encodeURIComponent(code)}/payments`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(body),
    cache: 'no-store',
    signal: signal ?? AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw await parseGuestError(response);
  return (await response.json()) as GuestPaymentDto;
}

export async function fetchGuestPayment(
  code: string,
  token: string,
  paymentId: string,
  etag: string | null,
  signal?: AbortSignal,
): Promise<ConditionalFetch<GuestPaymentDto>> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: 'Bearer ' + token,
  };
  if (etag) headers['If-None-Match'] = etag;
  const response = await fetch(
    `/api/v1/q/${encodeURIComponent(code)}/payments/${encodeURIComponent(paymentId)}`,
    {
      method: 'GET',
      headers,
      cache: 'no-store',
      signal: signal ?? AbortSignal.timeout(15_000),
    },
  );
  if (response.status === 304) return { notModified: true };
  if (!response.ok) throw await parseGuestError(response);
  return {
    notModified: false,
    etag: response.headers.get('etag'),
    data: (await response.json()) as GuestPaymentDto,
  };
}

export async function cancelGuestPayment(
  code: string,
  token: string,
  paymentId: string,
): Promise<GuestPaymentDto> {
  const response = await fetch(
    `/api/v1/q/${encodeURIComponent(code)}/payments/${encodeURIComponent(paymentId)}/cancel`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: 'Bearer ' + token,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) throw await parseGuestError(response);
  return (await response.json()) as GuestPaymentDto;
}

export async function fetchPayReturn(
  returnCode: string,
  session: { readonly token: string; readonly qrToken: string } | null,
  etag: string | null,
  signal?: AbortSignal,
): Promise<ConditionalFetch<PayReturnStateDto>> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (session) {
    headers.Authorization = 'Bearer ' + session.token;
    headers['X-QR-Token'] = session.qrToken;
  }
  if (etag) headers['If-None-Match'] = etag;
  const response = await fetch(`/api/v1/pay/${encodeURIComponent(returnCode)}`, {
    method: 'GET',
    headers,
    cache: 'no-store',
    signal: signal ?? AbortSignal.timeout(15_000),
  });
  if (response.status === 304) return { notModified: true };
  if (!response.ok) throw await parseGuestError(response);
  return {
    notModified: false,
    etag: response.headers.get('etag'),
    data: (await response.json()) as PayReturnStateDto,
  };
}
