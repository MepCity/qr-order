import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { readCookie } from './cookie.js';
import { requestIdOf, setEtag } from './preconditions.js';
import { StaffRecovery } from './staff-recovery.js';
import { StaffService } from './staff.service.js';
import type { AdminLimits } from './admin-limits.js';

export const ADMIN_LIMITS = Symbol('AdminLimits');

/** /v1/admin/staff and /v1/admin/invitations: OWNER only (staff.service.ts), but for join. */
@Controller('v1/admin')
export class StaffController {
  constructor(
    @Inject(StaffService) private readonly staff: StaffService,
    @Inject(StaffRecovery) private readonly recovery: StaffRecovery,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Get('staff')
  list(
    @Headers('cookie') cookie: string | undefined,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.staff.members(this.token(cookie), requestIdOf(res));
  }

  @Get('staff/:id')
  async get(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const member = await this.staff.member(this.token(cookie), id, requestIdOf(res));
    setEtag(res, member.version);
    return member;
  }

  @Patch('staff/:id')
  async setRole(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Body() raw: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const member = await this.staff.setRole(this.token(cookie), id, ifMatch, raw, requestIdOf(res));
    setEtag(res, member.version);
    return member;
  }

  @Post('staff/:id/revoke')
  @HttpCode(204)
  revoke(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.staff.revoke(this.token(cookie), id, ifMatch, requestIdOf(res));
  }

  @Get('invitations')
  invitations(
    @Headers('cookie') cookie: string | undefined,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.staff.invitations(this.token(cookie), requestIdOf(res));
  }

  @Post('invitations')
  @HttpCode(201)
  invite(
    @Headers('cookie') cookie: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() raw: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.staff.invite(this.token(cookie), raw, idempotencyKey, requestIdOf(res));
  }

  /** Any signed-in account: accepts an invitation addressed to it (staff-recovery.ts join). */
  @Post('invitations/join')
  @HttpCode(200)
  join(
    @Headers('cookie') cookie: string | undefined,
    @Body() raw: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.recovery.join(this.token(cookie), raw, requestIdOf(res));
  }

  @Post('invitations/:id/revoke')
  @HttpCode(204)
  revokeInvitation(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.staff.revokeInvitation(this.token(cookie), id, requestIdOf(res));
  }
}

/**
 * /v1/admin/auth/invitations and /v1/admin/auth/password-reset: without a session, in the login
 * limit family (http.ts ROUTES); see staff-recovery.ts.
 */
@Controller('v1/admin/auth')
export class StaffRecoveryController {
  constructor(
    @Inject(StaffRecovery) private readonly recovery: StaffRecovery,
    @Inject(ADMIN_LIMITS) private readonly limits: AdminLimits,
  ) {}

  @Post('invitations/inspect')
  @HttpCode(200)
  inspect(@Body() raw: unknown) {
    return this.recovery.inspect(raw);
  }

  @Post('invitations/accept')
  @HttpCode(200)
  accept(@Body() raw: unknown) {
    return this.recovery.accept(raw);
  }

  @Post('password-reset/request')
  @HttpCode(202)
  async requestReset(@Body() raw: unknown, @Req() req: IncomingMessage) {
    await this.recovery.requestReset(raw, this.limits.client(req));
    return {};
  }

  @Post('password-reset/confirm')
  @HttpCode(204)
  confirmReset(@Body() raw: unknown) {
    return this.recovery.confirmReset(raw);
  }
}
