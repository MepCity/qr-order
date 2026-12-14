import type { ServerResponse } from 'node:http';
import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Res } from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { readCookie } from './cookie.js';
import { requestIdOf, setEtag } from './preconditions.js';
import { VisitsService } from './visits.service.js';

@Controller('v1/admin')
export class VisitsController {
  constructor(
    @Inject(VisitsService) private readonly visits: VisitsService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Get('branches/:id/visits')
  listOpen(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.visits.listOpen(this.token(cookie), id, requestIdOf(res));
  }

  @Get('visits/:id')
  async detail(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const detail = await this.visits.detail(this.token(cookie), id, requestIdOf(res));
    setEtag(res, detail.visit.version);
    return detail;
  }

  @Post('points/:id/visits')
  @HttpCode(201)
  async open(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const visit = await this.visits.open(this.token(cookie), id, body, requestIdOf(res));
    setEtag(res, visit.version);
    return visit;
  }

  @Post('visits/:id/close')
  @HttpCode(200)
  async close(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const visit = await this.visits.close(this.token(cookie), id, ifMatch, body, requestIdOf(res));
    setEtag(res, visit.version);
    return visit;
  }
}
