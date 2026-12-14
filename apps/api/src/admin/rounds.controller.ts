import type { ServerResponse } from 'node:http';
import { Body, Controller, Headers, HttpCode, Inject, Param, Post, Res } from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { readCookie } from './cookie.js';
import { requestIdOf, setEtag } from './preconditions.js';
import { AdminRefundsService } from './refunds.service.js';
import { RoundsService } from './rounds.service.js';

@Controller('v1/admin/rounds')
export class RoundsController {
  constructor(
    @Inject(RoundsService) private readonly rounds: RoundsService,
    @Inject(AdminRefundsService) private readonly refunds: AdminRefundsService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Post(':id/accept')
  @HttpCode(200)
  async accept(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const round = await this.rounds.accept(this.token(cookie), id, ifMatch, requestIdOf(res));
    setEtag(res, round.version);
    return round;
  }

  @Post(':id/reject')
  @HttpCode(200)
  async reject(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const round = await this.rounds.reject(this.token(cookie), id, ifMatch, body, requestIdOf(res));
    setEtag(res, round.version);
    return round;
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
    const round = await this.rounds.cancel(this.token(cookie), id, ifMatch, body, requestIdOf(res));
    setEtag(res, round.version);
    return round;
  }

  @Post(':id/settlement')
  @HttpCode(200)
  async settlement(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const round = await this.rounds.settlement(
      this.token(cookie),
      id,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, round.version);
    return round;
  }

  @Post(':id/room-approval')
  @HttpCode(200)
  async roomApproval(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const round = await this.rounds.roomApproval(
      this.token(cookie),
      id,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, round.version);
    return round;
  }

  @Post(':id/manual-refund')
  @HttpCode(201)
  async manualRefund(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const refund = await this.refunds.recordManualRefund(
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
}
