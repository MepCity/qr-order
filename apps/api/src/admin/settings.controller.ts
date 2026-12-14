import type { ServerResponse } from 'node:http';
import { Body, Controller, Get, Headers, Inject, Param, Put, Res } from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { readCookie } from './cookie.js';
import { requestIdOf, setEtag } from './preconditions.js';
import { SettingsService } from './settings.service.js';

@Controller('v1/admin/settings')
export class SettingsController {
  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Get(':scope/:id')
  async get(
    @Headers('cookie') cookie: string | undefined,
    @Param('scope') scope: string,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const result = await this.settings.get(this.token(cookie), scope, id, requestIdOf(res));
    setEtag(res, result.version);
    return result;
  }

  @Put(':scope/:id')
  async put(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('scope') scope: string,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const result = await this.settings.put(
      this.token(cookie),
      scope,
      id,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, result.version);
    return result;
  }
}
