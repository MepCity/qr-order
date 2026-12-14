import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { REQUEST_ID_HEADER } from '../http.js';
import { AdminAuth } from './admin-auth.js';
import { clearedCookie, readCookie, sessionCookie } from './cookie.js';

export const STAFF_COOKIE = Symbol('StaffCookieConfig');

const requestId = (res: ServerResponse) => {
  const id = res.getHeader(REQUEST_ID_HEADER);
  return typeof id === 'string' ? id : undefined;
};

/**
 * /v1/admin/auth: staff login and session management. The session token travels only in the
 * cookie (never in a body, a path or a log line). The admin boundary (admin/admin-http.ts: origin
 * guard, per-client limits, no-store) runs before these handlers for every path under /v1/admin/.
 */
@Controller('v1/admin/auth')
export class AdminAuthController {
  constructor(
    @Inject(AdminAuth) private readonly auth: AdminAuth,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Post('login')
  @HttpCode(200)
  async login(
    @Body() raw: unknown,
    @Req() req: IncomingMessage,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const { token, me } = await this.auth.login(raw, this.auth.clientOf(req), requestId(res));
    // Always a new token: whatever cookie the browser sent is replaced (no session fixation).
    res.setHeader('Set-Cookie', sessionCookie(this.cookie, token));
    return me;
  }

  @Post('logout')
  @HttpCode(204)
  async logout(
    @Headers('cookie') cookie: string | undefined,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    // The cookie goes whatever the session's state; a dead session needs no ending.
    res.setHeader('Set-Cookie', clearedCookie(this.cookie));
    await this.auth.logout(this.token(cookie), requestId(res)).catch((error: unknown) => {
      if ((error as { status?: number }).status !== 401) throw error;
    });
  }

  @Get('me')
  me(
    @Headers('cookie') cookie: string | undefined,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.auth.me(this.token(cookie), requestId(res));
  }

  @Post('tenant')
  @HttpCode(200)
  tenant(
    @Headers('cookie') cookie: string | undefined,
    @Body() raw: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.auth.switchTenant(this.token(cookie), raw, requestId(res));
  }

  @Get('sessions')
  sessions(
    @Headers('cookie') cookie: string | undefined,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.auth.sessions(this.token(cookie), requestId(res));
  }

  @Delete('sessions')
  @HttpCode(200)
  async revokeOthers(
    @Headers('cookie') cookie: string | undefined,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return { revoked: await this.auth.revokeOtherSessions(this.token(cookie), requestId(res)) };
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  revoke(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.auth.revokeSession(this.token(cookie), id, requestId(res));
  }

  @Post('password')
  @HttpCode(204)
  password(
    @Headers('cookie') cookie: string | undefined,
    @Body() raw: unknown,
    @Req() req: IncomingMessage,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.auth.changePassword(
      this.token(cookie),
      raw,
      this.auth.clientOf(req),
      requestId(res),
    );
  }
}
