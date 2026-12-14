import type { ServerResponse } from 'node:http';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { readCookie } from './cookie.js';
import { requestIdOf, setEtag } from './preconditions.js';
import { AdminRefundsService } from './refunds.service.js';

@Controller('v1/admin')
export class AdminRefundsController {
  constructor(
    @Inject(AdminRefundsService) private readonly refunds: AdminRefundsService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Post('payments/:id/refunds')
  @HttpCode(201)
  async requestRefund(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const refund = await this.refunds.requestRefund(
      this.token(cookie),
      id,
      ifMatch,
      body,
      idempotencyKey,
      requestIdOf(res),
    );
    setEtag(res, refund.version);
    return refund;
  }

  @Post('refunds/:id/resolve')
  @HttpCode(200)
  async resolveRefund(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const refund = await this.refunds.resolveRefund(
      this.token(cookie),
      id,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, refund.version);
    return refund;
  }

  @Get('branches/:id/refunds')
  listBranchRefunds(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.refunds.listBranchRefunds(this.token(cookie), id, query, requestIdOf(res));
  }
}
