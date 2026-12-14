import type { IncomingMessage, ServerResponse } from 'node:http';
import { Controller, Get, Headers, Inject, Param, Res } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { conditional, sendConditional, type ConditionalResult } from './conditional.js';
import { Database } from './database.js';
import { ApiError, badRequest, notFound, unauthorized } from './errors.js';
import { mapGuestOpError } from './guest-operations.js';
import type { PayReturnMinimalDto } from './guest-payment-types.js';
import { RETURN_CODE_PATTERN, checkGuestPaymentByReturn } from './guest-payments.js';

export const PAY_RETURN_PREFIX = '/v1/pay/';
export const PAY_RETURN_ROUTE = '/v1/pay/:returnCode';
export const QR_TOKEN_HEADER = 'x-qr-token';

type Next = (error?: unknown) => void;

/**
 * Handles `POST /v1/pay/{returnCode}` before the JSON body parser: some providers return the
 * guest's browser with a form POST. Ignores the body completely and answers 303 See Other to the
 * storefront return page built strictly from `QR_PAYMENTS_RETURN_BASE` (never from `Host`).
 */
export function payReturnPost(returnBase: string | null) {
  return (req: IncomingMessage, res: ServerResponse, next: Next): void => {
    if (req.method !== 'POST') return next();
    const path = (req.url ?? '').split('?')[0] ?? '';
    if (!path.startsWith(PAY_RETURN_PREFIX)) return next();
    // exactRoutes let only `/v1/pay/<single-segment>` through.
    const returnCode = path.slice(PAY_RETURN_PREFIX.length);
    if (!RETURN_CODE_PATTERN.test(returnCode)) return next(badRequest('INVALID_REQUEST'));
    if (returnBase === null) return next(new ApiError(503, 'PAYMENTS_UNAVAILABLE'));
    // Drain and discard any inbound POST body without buffering or parsing it.
    req.resume();
    res.statusCode = 303;
    res.setHeader('Location', `${returnBase}/odeme/${returnCode}`);
    res.setHeader('Cache-Control', 'no-store');
    res.end();
  };
}

/**
 * Without a guest session on the device (another browser, a lost session): the state alone, by
 * the return code alone (`ledger.payment_by_return`, no tenant context; payments of the last 24
 * hours; a PENDING one is checked now as with a session). Unknown, older and malformed codes are
 * the same 404.
 */
export async function paymentByReturn(
  db: PoolClient,
  returnCode: string,
  ifNoneMatch: string | undefined,
): Promise<ConditionalResult<PayReturnMinimalDto>> {
  try {
    const { rows } = await db.query<{ r: PayReturnMinimalDto | null }>(
      'SELECT ledger.payment_by_return($1) AS r',
      [returnCode],
    );
    const state = rows[0]?.r;
    if (!state) throw notFound('NOT_FOUND');
    return conditional(state, ifNoneMatch);
  } catch (error) {
    throw mapGuestOpError(error);
  }
}

/**
 * `GET /v1/pay/{returnCode}` (docs/tahsilat.md "Dönüş", G2b): the return page polls the payment
 * by its return code; the QR token never appears in the URL. With the guest's session from device
 * storage (`Authorization: Bearer <guestToken>` and `X-QR-Token: <qrToken>`), a payment of that
 * session's visit, checked now (`ledger.guest_check_payment`); without either header, the minimal
 * state (`paymentByReturn`). One header without the other is 401 SESSION_REQUIRED. A malformed
 * code is refused before any database call; the per-address limit runs before this handler.
 */
@Controller('v1/pay')
export class PayReturnController {
  constructor(@Inject(Database) private readonly store: Database) {}

  @Get(':returnCode')
  async check(
    @Param('returnCode') returnCode: string,
    @Headers('authorization') auth: string | undefined,
    @Headers(QR_TOKEN_HEADER) qrToken: string | undefined,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res() res: ServerResponse,
  ) {
    if (!RETURN_CODE_PATTERN.test(returnCode)) throw badRequest('INVALID_REQUEST');
    if (auth === undefined && qrToken === undefined) {
      sendConditional(
        res,
        await this.store.withoutTenant((db) => paymentByReturn(db, returnCode, ifNoneMatch)),
      );
      return;
    }
    if (!auth || !qrToken) throw unauthorized('SESSION_REQUIRED');
    sendConditional(
      res,
      await this.store.atPoint(qrToken, (db, p) =>
        checkGuestPaymentByReturn(db, p, auth, returnCode, ifNoneMatch),
      ),
    );
  }
}
