import type { IncomingMessage } from 'node:http';
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { Database } from './database.js';
import { guestMenu } from './menu.js';
import { guestAt, openGuest, place, receipt } from './orders.js';
import { RateLimits } from './rate-limit/rate-limits.js';
import { basket, localeQuery, parse, requestKey } from './requests.js';

/** Guest API. `token` is the 22-character QR token printed on the point; see database.ts. */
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
    @Req() req: IncomingMessage,
    @Param('token') token: string,
    @Query('locale') locale: unknown,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ) {
    this.limits.guest(req);
    const requested = parse(localeQuery, locale);
    return this.store.atPoint(token, (db, p) => guestMenu(db, p, { requested, acceptLanguage }));
  }

  @Post('sessions')
  @Header('Cache-Control', 'no-store')
  open(@Req() req: IncomingMessage, @Param('token') token: string) {
    // Per address before any database work; per point once the token names a real point, so
    // made-up tokens cannot fill the point buckets and one busy table never blocks another.
    this.limits.sessionClient(req);
    return this.store.atPoint(token, (db, p) => {
      this.limits.sessionPoint(p.id);
      return openGuest(db, p);
    });
  }

  @Post('orders')
  @Header('Cache-Control', 'no-store')
  create(
    @Req() req: IncomingMessage,
    @Param('token') token: string,
    @Headers('authorization') auth: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ) {
    this.limits.guest(req);
    const input = parse(basket, raw),
      id = parse(requestKey, key);
    return this.store.atPoint(token, async (db, p) =>
      place(db, p, await guestAt(db, p, auth), id, input),
    );
  }

  @Get('orders/:id')
  @Header('Cache-Control', 'no-store')
  read(
    @Req() req: IncomingMessage,
    @Param('token') token: string,
    @Headers('authorization') auth: string | undefined,
    @Param('id') id: string,
  ) {
    this.limits.guest(req);
    const orderId = parse(requestKey, id);
    return this.store.atPoint(token, async (db, p) =>
      receipt(db, await guestAt(db, p, auth), orderId),
    );
  }
}
