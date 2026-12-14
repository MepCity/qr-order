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
import { MenuOverridesService } from './menu-overrides.service.js';
import { requestIdOf, setEtag } from './preconditions.js';

@Controller('v1/admin/menus/:menuId/choice-overrides')
export class MenuOverridesController {
  constructor(
    @Inject(MenuOverridesService) private readonly overrides: MenuOverridesService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Get()
  list(
    @Headers('cookie') cookie: string | undefined,
    @Param('menuId') menuId: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.overrides.list(this.token(cookie), menuId, query, requestIdOf(res));
  }

  @Get(':groupId/:choiceId')
  async get(
    @Headers('cookie') cookie: string | undefined,
    @Param('menuId') menuId: string,
    @Param('groupId') groupId: string,
    @Param('choiceId') choiceId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const override = await this.overrides.get(
      this.token(cookie),
      menuId,
      groupId,
      choiceId,
      requestIdOf(res),
    );
    setEtag(res, override.version);
    return override;
  }

  @Put(':groupId/:choiceId')
  async put(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('menuId') menuId: string,
    @Param('groupId') groupId: string,
    @Param('choiceId') choiceId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const override = await this.overrides.put(
      this.token(cookie),
      menuId,
      groupId,
      choiceId,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, override.version);
    return override;
  }

  @Delete(':groupId/:choiceId')
  @HttpCode(204)
  async remove(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('menuId') menuId: string,
    @Param('groupId') groupId: string,
    @Param('choiceId') choiceId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    await this.overrides.remove(
      this.token(cookie),
      menuId,
      groupId,
      choiceId,
      ifMatch,
      requestIdOf(res),
    );
  }
}
