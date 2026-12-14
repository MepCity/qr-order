import type { ServerResponse } from 'node:http';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { readCookie } from './cookie.js';
import { MenuBindingsService } from './menu-bindings.service.js';
import { requestIdOf, setEtag } from './preconditions.js';

@Controller('v1/admin/menu-bindings')
export class MenuBindingsController {
  constructor(
    @Inject(MenuBindingsService) private readonly bindings: MenuBindingsService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Get()
  list(
    @Headers('cookie') cookie: string | undefined,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.bindings.list(this.token(cookie), query, requestIdOf(res));
  }

  @Get(':scope/:id')
  async get(
    @Headers('cookie') cookie: string | undefined,
    @Param('scope') scope: string,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const binding = await this.bindings.get(this.token(cookie), scope, id, requestIdOf(res));
    setEtag(res, binding.version);
    return binding;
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
    const binding = await this.bindings.put(
      this.token(cookie),
      scope,
      id,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, binding.version);
    return binding;
  }

  @Delete(':scope/:id')
  @HttpCode(204)
  async remove(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('scope') scope: string,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    await this.bindings.remove(this.token(cookie), scope, id, ifMatch, requestIdOf(res));
  }
}
