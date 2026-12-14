import type { ServerResponse } from 'node:http';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { PublicSealingKey } from '@qr/payments';
import { sendConditional } from './conditional.js';
import { Database } from './database.js';
import {
  createCallBody,
  createGuestCall,
  readGuestRounds,
  withdrawGuestCall,
  withdrawGuestRound,
} from './guest-operations.js';
import {
  PAYMENTS_PUBLIC_KEY,
  cancelGuestPayment,
  readGuestBill,
  readGuestPayment,
  startGuestPayment,
  startPaymentBody,
} from './guest-payments.js';
import { guestMenu } from './menu.js';
import { guestAt, openGuest, place, receipt, sessionAt } from './orders.js';
import { RateLimits } from './rate-limit/rate-limits.js';
import { basket, localeQuery, parse, requestKey } from './requests.js';

/**
 * Guest API. `token` is the 22-character QR token printed on the point; see database.ts. The
 * per-client and unknown-client rate limits run before these handlers (guestRateLimit in http.ts).
 */
@Controller('v1/q/:token')
export class GuestController {
  constructor(
    @Inject(Database) private readonly store: Database,
    @Inject(RateLimits) private readonly limits: RateLimits,
    @Inject(PAYMENTS_PUBLIC_KEY) private readonly publicKey: PublicSealingKey | null,
  ) {}

  @Get('menu')
  @Header('Cache-Control', 'no-store')
  @Header('Vary', 'Accept-Language')
  menu(
    @Param('token') token: string,
    @Query('locale') locale: unknown,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ) {
    const requested = parse(localeQuery, locale);
    return this.store.atPoint(token, (db, p) => guestMenu(db, p, { requested, acceptLanguage }));
  }

  @Post('sessions')
  @Header('Cache-Control', 'no-store')
  open(@Param('token') token: string) {
    // Per point once the token names a real point, so made-up tokens cannot fill the point
    // buckets and one busy table never blocks another.
    return this.store.atPoint(token, (db, p) => {
      this.limits.sessionPoint(p.id);
      return openGuest(db, p);
    });
  }

  @Post('orders')
  @Header('Cache-Control', 'no-store')
  create(
    @Param('token') token: string,
    @Headers('authorization') auth: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ) {
    const input = parse(basket, raw),
      id = parse(requestKey, key);
    return this.store.atPoint(token, async (db, p) =>
      place(db, p, await sessionAt(db, p, auth), id, input),
    );
  }

  @Get('orders/:id')
  @Header('Cache-Control', 'no-store')
  read(
    @Param('token') token: string,
    @Headers('authorization') auth: string | undefined,
    @Param('id') id: string,
  ) {
    const orderId = parse(requestKey, id);
    return this.store.atPoint(token, async (db, p) =>
      receipt(db, await guestAt(db, p, auth), orderId),
    );
  }

  @Get('rounds')
  async rounds(
    @Param('token') token: string,
    @Headers('authorization') auth: string | undefined,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res() res: ServerResponse,
  ) {
    const result = await this.store.atPoint(token, (db, p) =>
      readGuestRounds(db, p, auth, ifNoneMatch),
    );
    sendConditional(res, result);
  }

  @Post('rounds/:id/withdraw')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  withdrawRound(
    @Param('token') token: string,
    @Headers('authorization') auth: string | undefined,
    @Param('id') id: string,
  ) {
    const roundId = parse(requestKey, id);
    return this.store.atPoint(token, (db, p) => withdrawGuestRound(db, p, auth, roundId));
  }

  @Post('calls')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  createCall(
    @Param('token') token: string,
    @Headers('authorization') auth: string | undefined,
    @Body() raw: unknown,
  ) {
    const { kind } = parse(createCallBody, raw);
    return this.store.atPoint(token, (db, p) => createGuestCall(db, p, auth, kind));
  }

  @Delete('calls/:id')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  withdrawCall(
    @Param('token') token: string,
    @Headers('authorization') auth: string | undefined,
    @Param('id') id: string,
  ) {
    const callId = parse(requestKey, id);
    return this.store.atPoint(token, (db, p) => withdrawGuestCall(db, p, auth, callId));
  }

  @Get('bill')
  async bill(
    @Param('token') token: string,
    @Headers('authorization') auth: string | undefined,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res() res: ServerResponse,
  ) {
    const result = await this.store.atPoint(token, (db, p) =>
      readGuestBill(db, p, auth, ifNoneMatch, this.publicKey),
    );
    sendConditional(res, result);
  }

  @Post('payments')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  startPayment(
    @Param('token') token: string,
    @Headers('authorization') auth: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ) {
    const idempotencyKey = parse(requestKey, key);
    const input = parse(startPaymentBody, raw);
    return this.store.atPoint(token, (db, p) =>
      startGuestPayment(db, p, auth, idempotencyKey, input, this.publicKey),
    );
  }

  @Get('payments/:id')
  async readPayment(
    @Param('token') token: string,
    @Headers('authorization') auth: string | undefined,
    @Param('id') id: string,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res() res: ServerResponse,
  ) {
    const paymentId = parse(requestKey, id);
    const result = await this.store.atPoint(token, (db, p) =>
      readGuestPayment(db, p, auth, paymentId, ifNoneMatch),
    );
    sendConditional(res, result);
  }

  @Post('payments/:id/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  cancelPayment(
    @Param('token') token: string,
    @Headers('authorization') auth: string | undefined,
    @Param('id') id: string,
  ) {
    const paymentId = parse(requestKey, id);
    return this.store.atPoint(token, (db, p) => cancelGuestPayment(db, p, auth, paymentId));
  }
}
