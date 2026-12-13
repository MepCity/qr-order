import { Body, Controller, Get, Header, Headers, Inject, Param, Post, Query } from '@nestjs/common';
import { Database } from './database.js';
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
}
