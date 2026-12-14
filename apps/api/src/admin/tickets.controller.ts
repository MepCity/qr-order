import type { ServerResponse } from 'node:http';
import { Body, Controller, Headers, HttpCode, Inject, Param, Post, Res } from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { readCookie } from './cookie.js';
import { requestIdOf, setEtag } from './preconditions.js';
import { TicketsService } from './tickets.service.js';

@Controller('v1/admin/tickets')
export class TicketsController {
  constructor(
    @Inject(TicketsService) private readonly tickets: TicketsService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Post(':id/advance')
  @HttpCode(200)
  async advance(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const ticket = await this.tickets.advance(this.token(cookie), id, ifMatch, requestIdOf(res));
    setEtag(res, ticket.version);
    return ticket;
  }

  @Post(':id/revert')
  @HttpCode(200)
  async revert(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const ticket = await this.tickets.revert(this.token(cookie), id, ifMatch, requestIdOf(res));
    setEtag(res, ticket.version);
    return ticket;
  }

  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const ticket = await this.tickets.cancel(
      this.token(cookie),
      id,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, ticket.version);
    return ticket;
  }

  @Post(':id/items/:itemNo/void')
  @HttpCode(200)
  async voidItem(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Param('itemNo') itemNo: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const card = await this.tickets.voidItem(
      this.token(cookie),
      id,
      itemNo,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, card.version);
    return card;
  }
}
