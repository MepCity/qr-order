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
import { MenuItemsService } from './menu-items.service.js';
import { requestIdOf, setEtag } from './preconditions.js';

@Controller('v1/admin/menus/:menuId')
export class MenuItemsController {
  constructor(
    @Inject(MenuItemsService) private readonly items: MenuItemsService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Get('sections/:sectionId/items')
  list(
    @Headers('cookie') cookie: string | undefined,
    @Param('menuId') menuId: string,
    @Param('sectionId') sectionId: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.items.list(this.token(cookie), menuId, sectionId, query, requestIdOf(res));
  }

  @Post('sections/:sectionId/items')
  @HttpCode(201)
  async create(
    @Headers('cookie') cookie: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Param('menuId') menuId: string,
    @Param('sectionId') sectionId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const item = await this.items.create(
      this.token(cookie),
      menuId,
      sectionId,
      body,
      key,
      requestIdOf(res),
    );
    setEtag(res, item.version);
    return item;
  }

  @Put('sections/:sectionId/items/order')
  reorder(
    @Headers('cookie') cookie: string | undefined,
    @Param('menuId') menuId: string,
    @Param('sectionId') sectionId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.items.reorder(this.token(cookie), menuId, sectionId, body, requestIdOf(res));
  }

  @Get('items/:productId')
  async get(
    @Headers('cookie') cookie: string | undefined,
    @Param('menuId') menuId: string,
    @Param('productId') productId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const item = await this.items.get(this.token(cookie), menuId, productId, requestIdOf(res));
    setEtag(res, item.version);
    return item;
  }

  @Patch('items/:productId')
  async update(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('menuId') menuId: string,
    @Param('productId') productId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const item = await this.items.update(
      this.token(cookie),
      menuId,
      productId,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, item.version);
    return item;
  }

  @Post('items/:productId/archive')
  @HttpCode(200)
  async archive(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('menuId') menuId: string,
    @Param('productId') productId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const item = await this.items.archive(
      this.token(cookie),
      menuId,
      productId,
      ifMatch,
      requestIdOf(res),
    );
    setEtag(res, item.version);
    return item;
  }

  @Post('items/:productId/restore')
  @HttpCode(200)
  async restore(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('menuId') menuId: string,
    @Param('productId') productId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const item = await this.items.restore(
      this.token(cookie),
      menuId,
      productId,
      ifMatch,
      requestIdOf(res),
    );
    setEtag(res, item.version);
    return item;
  }
}
