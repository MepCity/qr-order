import 'reflect-metadata';
import {
  Module,
  Controller,
  Get,
  Post,
  Param,
  Headers,
  Body,
  Inject,
  Header,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { resolvePaymentPolicy } from '@qr/domain';
import { Database } from './database.js';
import { basket, requestKey, codeSchema, parse } from './requests.js';
import { guestAt, openGuest, place, receipt } from './orders.js';

@Controller('v1/points/:code')
class GuestController {
  constructor(@Inject(Database) private readonly store: Database) {}
  @Get('menu')
  @Header('Cache-Control', 'no-store')
  menu(@Param('code') code: string) {
    return this.store.atPoint(parse(codeSchema, code), async (db, p) => {
      const items = await db.query(
        'SELECT id,name,name_en AS "nameEn",category_id AS "categoryId",price_minor AS "priceMinor",available FROM products ORDER BY id',
      );
      const categories = await db.query(
        'SELECT id,name,name_en AS "nameEn" FROM categories ORDER BY position',
      );
      return {
        mode: 'DEMO',
        venue: p.venue,
        brand: p.brand,
        point: p.label,
        currency: p.currency,
        policy: resolvePaymentPolicy(p),
        categories: categories.rows,
        items: items.rows,
      };
    });
  }
  @Post('sessions')
  @Header('Cache-Control', 'no-store')
  open(@Param('code') code: string) {
    return this.store.atPoint(parse(codeSchema, code), openGuest);
  }
  @Post('orders')
  @Header('Cache-Control', 'no-store')
  create(
    @Param('code') code: string,
    @Headers('authorization') auth: string,
    @Headers('idempotency-key') key: string,
    @Body() raw: unknown,
  ) {
    const input = parse(basket, raw),
      id = parse(requestKey, key);
    return this.store.atPoint(parse(codeSchema, code), async (db, p) =>
      place(db, p, await guestAt(db, p, auth), id, input),
    );
  }
  @Get('orders/:id')
  @Header('Cache-Control', 'no-store')
  read(
    @Param('code') code: string,
    @Headers('authorization') auth: string,
    @Param('id') id: string,
  ) {
    const orderId = parse(requestKey, id);
    return this.store.atPoint(parse(codeSchema, code), async (db, p) =>
      receipt(db, await guestAt(db, p, auth), orderId),
    );
  }
}
export async function createApp(url: string) {
  @Module({
    controllers: [GuestController],
    providers: [{ provide: Database, useFactory: () => new Database(url) }],
  })
  class ApiModule {}
  return NestFactory.create(ApiModule, { logger: ['error', 'warn'] });
}
