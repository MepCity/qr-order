import { PAYMENT_SCOPES } from '@qr/domain';
import { seal, type BuyerField, type PublicSealingKey } from '@qr/payments';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { conditional, type ConditionalResult } from './conditional.js';
import { ApiError, badRequest, notFound, unauthorized, unprocessable } from './errors.js';
import {
  guestSessionHash,
  guestUnexpiredSessionHash,
  mapGuestOpError,
} from './guest-operations.js';
import type { GuestBillDto, GuestPaymentDto, PayReturnStateDto } from './guest-payment-types.js';
import type { Point } from './point.repository.js';
import { requestKey } from './requests.js';

/** Injection token for the public sealing key (`null` when payments are not configured). */
export const PAYMENTS_PUBLIC_KEY = Symbol('PAYMENTS_PUBLIC_KEY');

const MAX_AMOUNT_MINOR = Number.MAX_SAFE_INTEGER;
export const RETURN_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const noNul = (value: string) => !value.includes('\0');

const boundedField = (max: number) =>
  z
    .string()
    .max(max * 2)
    .refine(noNul)
    .transform((value) => value.trim())
    .pipe(z.string().min(1).max(max));

const buyerInputSchema = z.strictObject({
  name: boundedField(100).optional(),
  surname: boundedField(100).optional(),
  email: boundedField(254)
    .refine((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
    .optional(),
  phone: boundedField(32).optional(),
  identityNumber: boundedField(32).optional(),
  address: boundedField(500).optional(),
  city: boundedField(100).optional(),
  country: boundedField(100).optional(),
});

export const startPaymentBody = z
  .strictObject({
    scope: z.enum(PAYMENT_SCOPES),
    roundId: requestKey.optional(),
    amountMinor: z.int().min(1).max(MAX_AMOUNT_MINOR).optional(),
    /** The amount is the scope's whole available amount as shown (409 AMOUNT_CHANGED if not). */
    exact: z.boolean().optional(),
    buyer: buyerInputSchema.optional(),
    buyerConsent: z.boolean().optional(),
  })
  .superRefine((body, ctx) => {
    if (body.scope === 'ROUND' && body.roundId === undefined) {
      ctx.issues.push({ code: 'custom', path: ['roundId'], message: 'required', input: body });
    }
    if (body.scope !== 'ROUND' && body.roundId !== undefined) {
      ctx.issues.push({ code: 'custom', path: ['roundId'], message: 'forbidden', input: body });
    }
    if (body.exact === true && body.amountMinor === undefined) {
      ctx.issues.push({ code: 'custom', path: ['amountMinor'], message: 'required', input: body });
    }
  });

export type StartPaymentInput = z.output<typeof startPaymentBody>;

/** Reads the guest's bill (decision 50) with strong ETag support for polling. */
export async function readGuestBill(
  db: PoolClient,
  p: Point,
  auth: string | undefined,
  ifNoneMatch: string | undefined,
  publicKey: PublicSealingKey | null,
): Promise<ConditionalResult<GuestBillDto>> {
  const hash = await guestSessionHash(db, p, auth);
  const { rows } = await db.query<{ r: GuestBillDto | null }>('SELECT ledger.guest_bill($1) AS r', [
    hash,
  ]);
  const raw = rows[0]?.r;
  if (!raw) throw unauthorized('SESSION_INVALID');
  return conditional<GuestBillDto>(
    publicKey === null ? { ...raw, online: false } : raw,
    ifNoneMatch,
  );
}

/**
 * Validates and seals buyer fields required by the tenant's active account (`bill.buyerFields`).
 * Returns null when no buyer fields are required or when buyer data are omitted (letting the
 * database enforce idempotent replay and online-disabled checks before BUYER_DATA_REQUIRED).
 */
function sealBuyerIfGiven(
  required: readonly BuyerField[],
  input: StartPaymentInput,
  publicKey: PublicSealingKey,
  tenantId: string,
  idempotencyKey: string,
): { sealed: Buffer; keyVersion: number } | null {
  if (required.length === 0) {
    if (input.buyer !== undefined || input.buyerConsent !== undefined) {
      throw badRequest('INVALID_REQUEST');
    }
    return null;
  }
  if (input.buyer === undefined) {
    if (input.buyerConsent !== undefined) throw unprocessable('BUYER_DATA_REQUIRED');
    return null;
  }
  const requiredSet = new Set<string>(required);
  for (const [field, value] of Object.entries(input.buyer)) {
    if (value !== undefined && !requiredSet.has(field)) {
      throw badRequest('INVALID_REQUEST');
    }
  }
  if (input.buyerConsent !== true) throw unprocessable('BUYER_DATA_REQUIRED');
  const clean: Record<string, string> = {};
  for (const field of required) {
    const value = input.buyer[field];
    if (value === undefined) throw unprocessable('BUYER_DATA_REQUIRED');
    clean[field] = value;
  }
  const plaintext = Buffer.from(JSON.stringify(clean), 'utf8');
  try {
    return {
      sealed: seal(publicKey, plaintext, {
        purpose: 'buyer',
        tenantId,
        requestKey: idempotencyKey,
      }),
      keyVersion: publicKey.version,
    };
  } finally {
    plaintext.fill(0);
  }
}

/**
 * Starts an online payment (CREATED) with holds on the selected scope. Buyer fields are sealed by
 * the API with the public sealing key (purpose 'buyer', tenantId, requestKey); sealed blobs from
 * the client are rejected by the strict schema.
 */
export async function startGuestPayment(
  db: PoolClient,
  p: Point,
  auth: string | undefined,
  idempotencyKey: string,
  input: StartPaymentInput,
  publicKey: PublicSealingKey | null,
): Promise<GuestPaymentDto> {
  const hash = await guestSessionHash(db, p, auth);
  if (publicKey === null) throw new ApiError(503, 'PAYMENTS_UNAVAILABLE');
  const { rows: billRows } = await db.query<{ r: GuestBillDto | null }>(
    'SELECT ledger.guest_bill($1) AS r',
    [hash],
  );
  const bill = billRows[0]?.r;
  if (!bill) throw unauthorized('SESSION_INVALID');
  const sealedBuyer = sealBuyerIfGiven(
    bill.buyerFields,
    input,
    publicKey,
    p.tenantId,
    idempotencyKey,
  );
  try {
    const { rows } = await db.query<{ r: GuestPaymentDto | null }>(
      'SELECT ledger.guest_start_payment($1, $2::uuid, $3, $4::uuid, $5::bigint, $6::bytea, $7::integer, $8::boolean) AS r',
      [
        hash,
        idempotencyKey,
        input.scope,
        input.roundId ?? null,
        input.amountMinor === undefined ? null : String(input.amountMinor),
        sealedBuyer?.sealed ?? null,
        sealedBuyer?.keyVersion ?? null,
        input.exact ?? false,
      ],
    );
    const payment = rows[0]?.r;
    if (!payment) throw notFound('NOT_FOUND');
    return payment;
  } catch (error) {
    throw mapGuestOpError(error);
  }
}

/** Reads one payment of the guest's visit by id (`redirect` only while PENDING). ETag friendly. */
export async function readGuestPayment(
  db: PoolClient,
  p: Point,
  auth: string | undefined,
  paymentId: string,
  ifNoneMatch: string | undefined,
): Promise<ConditionalResult<GuestPaymentDto>> {
  const hash = await guestUnexpiredSessionHash(db, p, auth);
  const { rows } = await db.query<{ r: GuestPaymentDto | null }>(
    'SELECT ledger.guest_payment($1, $2::uuid) AS r',
    [hash, paymentId],
  );
  const payment = rows[0]?.r;
  if (!payment) throw notFound('NOT_FOUND');
  return conditional(payment, ifNoneMatch);
}

/** Cancels a CREATED payment immediately or requests cancellation of a PENDING one (decision 57). */
export async function cancelGuestPayment(
  db: PoolClient,
  p: Point,
  auth: string | undefined,
  paymentId: string,
): Promise<GuestPaymentDto> {
  const hash = await guestUnexpiredSessionHash(db, p, auth);
  try {
    const { rows } = await db.query<{ r: GuestPaymentDto | null }>(
      'SELECT ledger.guest_cancel_payment($1, $2::uuid) AS r',
      [hash, paymentId],
    );
    const payment = rows[0]?.r;
    if (!payment) throw notFound('NOT_FOUND');
    return payment;
  } catch (error) {
    throw mapGuestOpError(error);
  }
}

/**
 * The return page with the guest's session (docs/tahsilat.md "G2b için kesin kurallar"): asks the
 * payments service to check the payment now (`ledger.guest_check_payment`, at most once per 30 s)
 * and answers its state; only a payment of the session's visit, anything else is 404.
 */
export async function checkGuestPaymentByReturn(
  db: PoolClient,
  p: Point,
  auth: string | undefined,
  returnCode: string,
  ifNoneMatch: string | undefined,
): Promise<ConditionalResult<PayReturnStateDto>> {
  const hash = await guestUnexpiredSessionHash(db, p, auth);
  try {
    const { rows } = await db.query<{ r: GuestPaymentDto | null }>(
      'SELECT ledger.guest_check_payment($1, $2) AS r',
      [hash, returnCode],
    );
    const payment = rows[0]?.r;
    if (!payment) throw notFound('NOT_FOUND');
    return conditional<PayReturnStateDto>(
      {
        id: payment.id,
        version: payment.version,
        state: payment.state,
        amountMinor: payment.amountMinor,
        currency: payment.currency,
        createdAt: payment.createdAt,
        expiresAt: payment.expiresAt,
        cancelRequested: payment.cancelRequested,
      },
      ifNoneMatch,
    );
  } catch (error) {
    throw mapGuestOpError(error);
  }
}
