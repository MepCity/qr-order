import type { ServerResponse } from 'node:http';
import { Body, Controller, Get, Headers, HttpCode, Inject, Post, Put, Res } from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { readCookie } from './cookie.js';
import { PaymentAccountService } from './payment-account.service.js';
import { requestIdOf, setEtag } from './preconditions.js';

@Controller('v1/admin/payment-account')
export class PaymentAccountController {
  constructor(
    @Inject(PaymentAccountService) private readonly accounts: PaymentAccountService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Get()
  async get(
    @Headers('cookie') cookie: string | undefined,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const summary = await this.accounts.get(this.token(cookie), requestIdOf(res));
    if (summary.account) setEtag(res, summary.account.version);
    return summary;
  }

  @Put()
  @HttpCode(200)
  async set(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const account = await this.accounts.set(this.token(cookie), ifMatch, body, requestIdOf(res));
    setEtag(res, account.version);
    return account;
  }

  @Post('disable')
  @HttpCode(200)
  async disable(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const account = await this.accounts.disable(this.token(cookie), ifMatch, requestIdOf(res));
    setEtag(res, account.version);
    return account;
  }
}
