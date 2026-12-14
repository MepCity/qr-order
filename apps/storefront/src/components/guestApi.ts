import type {
  CallKind,
  CallState,
  GuestRoundStatus,
  PaymentMethod,
  RoundEndReasonCode,
  RoundState,
} from '@qr/domain';
import { ApiError } from './cart';

export interface GuestRoundLineDto {
  readonly position: number;
  readonly name: string;
  readonly quantity: number;
  readonly unitMinor: number;
  readonly voided: boolean;
}

export interface GuestRoundDto {
  readonly id: string;
  readonly number: number | null;
  readonly state: RoundState;
  readonly status: GuestRoundStatus;
  readonly paymentMethod: PaymentMethod;
  readonly currency: string;
  readonly totalMinor: number;
  readonly voidedMinor: number;
  readonly createdAt: string;
  readonly reason: string | null;
  readonly reasonCode?: RoundEndReasonCode | null;
  readonly lines: readonly GuestRoundLineDto[];
}

export interface GuestCallDto {
  readonly id: string;
  readonly version: number;
  readonly kind: CallKind;
  readonly state: CallState;
  readonly visitId: string;
  readonly pointId: string;
  readonly createdAt: string;
  readonly acknowledgedAt: string | null;
  readonly doneAt: string | null;
  readonly withdrawnAt: string | null;
}

/** A call of the guest's table as the rounds answer lists it (open or acknowledged only). */
export type GuestCallStatus = Pick<
  GuestCallDto,
  'id' | 'version' | 'kind' | 'state' | 'createdAt' | 'acknowledgedAt'
>;

export class GuestOpError extends ApiError {
  constructor(
    status: number,
    message: string,
    details?: unknown,
    readonly retryAfterSeconds?: number,
  ) {
    super(status, message, details);
  }
}

export type RoundsFetchResult =
  | { readonly notModified: true }
  | {
      readonly notModified: false;
      readonly etag: string | null;
      readonly rounds: readonly GuestRoundDto[];
      readonly calls: readonly GuestCallStatus[];
    };

function parseRetryAfter(header: string | null): number | undefined {
  if (header === null) return undefined;
  const trimmed = header.trim();
  return /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : undefined;
}

export async function parseGuestError(response: Response): Promise<GuestOpError> {
  let body: { message?: unknown; details?: unknown } = {};
  try {
    const parsed: unknown = await response.json();
    if (parsed && typeof parsed === 'object') body = parsed;
  } catch {
    // Non-JSON gateway error.
  }
  const code = typeof body.message === 'string' ? body.message : 'HTTP_' + response.status;
  return new GuestOpError(
    response.status,
    code,
    body.details,
    parseRetryAfter(response.headers.get('retry-after')),
  );
}

const parseError = parseGuestError;

export async function fetchGuestRounds(
  code: string,
  token: string,
  etag: string | null,
  signal?: AbortSignal,
): Promise<RoundsFetchResult> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: 'Bearer ' + token,
  };
  if (etag) headers['If-None-Match'] = etag;
  const response = await fetch(`/api/v1/q/${encodeURIComponent(code)}/rounds`, {
    method: 'GET',
    headers,
    cache: 'no-store',
    signal: signal ?? AbortSignal.timeout(15_000),
  });
  if (response.status === 304) return { notModified: true };
  if (!response.ok) throw await parseError(response);
  const parsed = (await response.json()) as {
    rounds?: GuestRoundDto[];
    calls?: GuestCallStatus[];
  };
  return {
    notModified: false,
    etag: response.headers.get('etag'),
    rounds: Array.isArray(parsed.rounds) ? parsed.rounds : [],
    calls: Array.isArray(parsed.calls) ? parsed.calls : [],
  };
}

export async function withdrawGuestRound(
  code: string,
  token: string,
  roundId: string,
): Promise<GuestRoundDto> {
  const response = await fetch(
    `/api/v1/q/${encodeURIComponent(code)}/rounds/${encodeURIComponent(roundId)}/withdraw`,
    {
      method: 'POST',
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as GuestRoundDto;
}

export async function createGuestCall(
  code: string,
  token: string,
  kind: CallKind,
): Promise<GuestCallDto> {
  const response = await fetch(`/api/v1/q/${encodeURIComponent(code)}/calls`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ kind }),
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as GuestCallDto;
}

export async function withdrawGuestCall(
  code: string,
  token: string,
  callId: string,
): Promise<GuestCallDto> {
  const response = await fetch(
    `/api/v1/q/${encodeURIComponent(code)}/calls/${encodeURIComponent(callId)}`,
    {
      method: 'DELETE',
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as GuestCallDto;
}
