import { CALL_KINDS, type CallKind } from '@qr/domain';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ApiError, badRequest, conflict, notFound, unauthorized } from './errors.js';
import { conditional, matchesIfNoneMatch, type ConditionalResult } from './conditional.js';
import { sha256Hex } from './hash.js';
import { guestAt, sessionAt } from './orders.js';
import { paymentApiError } from './payment-errors.js';
import type { Point } from './point.repository.js';
import { pointSettings } from './settings.js';

export const createCallBody = z.strictObject({
  kind: z.enum(CALL_KINDS),
});

export interface GuestRoundDto {
  readonly id: string;
  readonly number: number | null;
  readonly state: string;
  readonly status: string;
  readonly paymentMethod: string;
  readonly currency: string;
  readonly totalMinor: number;
  readonly voidedMinor: number;
  readonly createdAt: string;
  readonly reason: string | null;
  readonly reasonCode: string | null;
  readonly lines: readonly {
    readonly position: number;
    readonly name: string;
    readonly quantity: number;
    readonly unitMinor: number;
    readonly voided: boolean;
  }[];
}

export interface GuestCallDto {
  readonly id: string;
  readonly version: number;
  readonly kind: CallKind;
  readonly state: string;
  readonly visitId: string;
  readonly pointId: string;
  readonly createdAt: string;
  readonly acknowledgedAt: string | null;
  readonly acknowledgedBy: string | null;
  readonly doneAt: string | null;
  readonly doneBy: string | null;
  readonly withdrawnAt: string | null;
}

/** A call of the guest's visit as the guest sees it (no staff identities). */
export interface GuestCallStatusDto {
  readonly id: string;
  readonly version: number;
  readonly kind: CallKind;
  readonly state: 'OPEN' | 'ACKNOWLEDGED';
  readonly createdAt: string;
  readonly acknowledgedAt: string | null;
}

/** What the guest's rounds poll answers (ETag: the database's guest_rounds_token). */
export interface GuestRoundsPayload {
  readonly rounds: readonly GuestRoundDto[];
  readonly calls: readonly GuestCallStatusDto[];
}

export async function guestSessionHash(db: PoolClient, p: Point, auth?: string): Promise<string> {
  await guestAt(db, p, auth);
  if (!auth?.startsWith('Bearer ')) throw unauthorized('SESSION_REQUIRED');
  return sha256Hex(auth.slice(7));
}

/** Authentic, unexpired session at this point, even after the visit closed (reading/returning from payments). */
export async function guestUnexpiredSessionHash(
  db: PoolClient,
  p: Point,
  auth?: string,
): Promise<string> {
  await sessionAt(db, p, auth);
  if (!auth?.startsWith('Bearer ')) throw unauthorized('SESSION_REQUIRED');
  return sha256Hex(auth.slice(7));
}

export function mapGuestOpError(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return error;
  const { code, constraint } = error as { code?: unknown; constraint?: unknown };
  if (typeof code !== 'string') return error;
  const paymentError = typeof constraint === 'string' ? paymentApiError(constraint) : undefined;
  if (paymentError) return paymentError;
  if (constraint === 'service_calls_rate') return new ApiError(429, 'RATE_LIMITED', undefined, 60);
  if (constraint === 'service_calls_kind') return badRequest('INVALID_REQUEST');
  if (constraint === 'service_calls_open_visit') return unauthorized('SESSION_INVALID');
  if (constraint === 'rounds_transition' || constraint === 'service_calls_transition') {
    return conflict('INVALID_TRANSITION');
  }
  if (constraint === 'operations_read_committed') {
    return new ApiError(409, 'TRY_AGAIN', undefined, 1);
  }
  return error;
}

/**
 * Lists the guest session's own rounds with status and round number, and the open or acknowledged
 * calls of its visit, checking the cheap change token first so unchanged polls answer 304 without
 * building the list.
 */
export async function readGuestRounds(
  db: PoolClient,
  p: Point,
  auth: string | undefined,
  ifNoneMatch: string | undefined,
): Promise<ConditionalResult<GuestRoundsPayload>> {
  const hash = await guestSessionHash(db, p, auth);
  const { rows: tokenRows } = await db.query<{ token: string | null }>(
    'SELECT guest_rounds_token($1) AS token',
    [hash],
  );
  const token = tokenRows[0]?.token;
  if (token === null || token === undefined) throw unauthorized('SESSION_INVALID');
  const etag = `"${token}"`;
  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    return { notModified: true, etag };
  }
  const { rows } = await db.query<{
    r: { token: string; rounds: GuestRoundDto[]; calls: GuestCallStatusDto[] } | null;
  }>('SELECT guest_rounds($1) AS r', [hash]);
  const payload = rows[0]?.r;
  if (!payload) throw unauthorized('SESSION_INVALID');
  return conditional<GuestRoundsPayload>(
    { rounds: payload.rounds, calls: payload.calls },
    undefined,
    `"${payload.token}"`,
  );
}

/** Withdraws the guest session's own awaiting round (`AWAITING_*` → `WITHDRAWN`). */
export async function withdrawGuestRound(
  db: PoolClient,
  p: Point,
  auth: string | undefined,
  roundId: string,
): Promise<GuestRoundDto> {
  const hash = await guestSessionHash(db, p, auth);
  try {
    const { rows } = await db.query<{ r: GuestRoundDto | null }>(
      'SELECT guest_withdraw_round($1, $2) AS r',
      [hash, roundId],
    );
    const round = rows[0]?.r;
    if (!round) throw notFound('NOT_FOUND');
    return round;
  } catch (error) {
    throw mapGuestOpError(error);
  }
}

/**
 * Opens a waiter or bill call for the session's open visit, or returns the existing open one of
 * that kind. Only where the point's resolved `service.callWaiter` setting is on (off by default,
 * and off while a stored settings document is invalid): otherwise 409 CALLS_DISABLED, after the
 * session check. Withdrawing a call stays possible whatever the setting says now.
 */
export async function createGuestCall(
  db: PoolClient,
  p: Point,
  auth: string | undefined,
  kind: CallKind,
): Promise<GuestCallDto> {
  const hash = await guestSessionHash(db, p, auth);
  const settings = pointSettings(p.settings, p.capabilities);
  if (!settings.valid || !settings.resolved.service.callWaiter) throw conflict('CALLS_DISABLED');
  try {
    const { rows } = await db.query<{ r: GuestCallDto | null }>(
      'SELECT guest_create_call($1, $2) AS r',
      [hash, kind],
    );
    const call = rows[0]?.r;
    if (!call) throw unauthorized('SESSION_INVALID');
    return call;
  } catch (error) {
    throw mapGuestOpError(error);
  }
}

/** Withdraws an OPEN service call belonging to the session's visit. */
export async function withdrawGuestCall(
  db: PoolClient,
  p: Point,
  auth: string | undefined,
  callId: string,
): Promise<GuestCallDto> {
  const hash = await guestSessionHash(db, p, auth);
  try {
    const { rows } = await db.query<{ r: GuestCallDto | null }>(
      'SELECT guest_withdraw_call($1, $2) AS r',
      [hash, callId],
    );
    const call = rows[0]?.r;
    if (!call) throw notFound('NOT_FOUND');
    return call;
  } catch (error) {
    throw mapGuestOpError(error);
  }
}
