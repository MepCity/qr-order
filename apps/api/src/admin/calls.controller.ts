import type { ServerResponse } from 'node:http';
import { Controller, Headers, HttpCode, Inject, Param, Post, Res } from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { CallsService } from './calls.service.js';
import { readCookie } from './cookie.js';
import { requestIdOf, setEtag } from './preconditions.js';

@Controller('v1/admin/calls')
export class CallsController {
  constructor(
    @Inject(CallsService) private readonly calls: CallsService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Post(':id/acknowledge')
  @HttpCode(200)
  async acknowledge(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const call = await this.calls.acknowledge(this.token(cookie), id, ifMatch, requestIdOf(res));
    setEtag(res, call.version);
    return call;
  }

  @Post(':id/done')
  @HttpCode(200)
  async done(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const call = await this.calls.done(this.token(cookie), id, ifMatch, requestIdOf(res));
    setEtag(res, call.version);
    return call;
  }
}
