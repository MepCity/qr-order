import type { ServerResponse } from 'node:http';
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
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { readCookie } from './cookie.js';
import { MenuSectionsService } from './menu-sections.service.js';
import { requestIdOf, setEtag } from './preconditions.js';

@Controller('v1/admin/menus/:menuId/sections')
export class MenuSectionsController {
  constructor(
    @Inject(MenuSectionsService) private readonly sections: MenuSectionsService,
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
    return this.sections.list(this.token(cookie), menuId, query, requestIdOf(res));
  }

  @Post()
  @HttpCode(201)
  async create(
    @Headers('cookie') cookie: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Param('menuId') menuId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const section = await this.sections.create(
      this.token(cookie),
      menuId,
      body,
      key,
      requestIdOf(res),
    );
    setEtag(res, section.version);
    return section;
  }

  @Put('order')
  reorder(
    @Headers('cookie') cookie: string | undefined,
    @Param('menuId') menuId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.sections.reorder(this.token(cookie), menuId, body, requestIdOf(res));
  }

  @Get(':sectionId')
  async get(
    @Headers('cookie') cookie: string | undefined,
    @Param('menuId') menuId: string,
    @Param('sectionId') sectionId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const section = await this.sections.get(
      this.token(cookie),
      menuId,
      sectionId,
      requestIdOf(res),
    );
    setEtag(res, section.version);
    return section;
  }

  @Patch(':sectionId')
  async update(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('menuId') menuId: string,
    @Param('sectionId') sectionId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const section = await this.sections.update(
      this.token(cookie),
      menuId,
      sectionId,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, section.version);
    return section;
  }

  @Post(':sectionId/archive')
  @HttpCode(200)
  async archive(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('menuId') menuId: string,
    @Param('sectionId') sectionId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const section = await this.sections.archive(
      this.token(cookie),
      menuId,
      sectionId,
      ifMatch,
      requestIdOf(res),
    );
    setEtag(res, section.version);
    return section;
  }

  @Post(':sectionId/restore')
  @HttpCode(200)
  async restore(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('menuId') menuId: string,
    @Param('sectionId') sectionId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const section = await this.sections.restore(
      this.token(cookie),
      menuId,
      sectionId,
      ifMatch,
      requestIdOf(res),
    );
    setEtag(res, section.version);
    return section;
  }
}
