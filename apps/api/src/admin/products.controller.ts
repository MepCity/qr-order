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
import { requestIdOf, setEtag } from './preconditions.js';
import { ProductsService } from './products.service.js';

@Controller('v1/admin/products')
export class ProductsController {
  constructor(
    @Inject(ProductsService) private readonly products: ProductsService,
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
    return this.products.list(this.token(cookie), query, requestIdOf(res));
  }

  @Get(':id')
  async get(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const product = await this.products.get(this.token(cookie), id, requestIdOf(res));
    setEtag(res, product.version);
    return product;
  }

  @Post()
  @HttpCode(201)
  async create(
    @Headers('cookie') cookie: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const product = await this.products.create(this.token(cookie), body, key, requestIdOf(res));
    setEtag(res, product.version);
    return product;
  }

  @Patch(':id')
  async update(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const product = await this.products.update(
      this.token(cookie),
      id,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, product.version);
    return product;
  }

  @Post(':id/archive')
  @HttpCode(200)
  async archive(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const product = await this.products.archive(this.token(cookie), id, ifMatch, requestIdOf(res));
    setEtag(res, product.version);
    return product;
  }

  @Post(':id/restore')
  @HttpCode(200)
  async restore(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const product = await this.products.restore(this.token(cookie), id, ifMatch, requestIdOf(res));
    setEtag(res, product.version);
    return product;
  }

  @Get(':id/option-groups')
  async listOptionGroups(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const result = await this.products.listOptionGroups(this.token(cookie), id, requestIdOf(res));
    setEtag(res, result.productVersion);
    return { items: result.items };
  }

  @Put(':id/option-groups')
  async replaceOptionGroups(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const result = await this.products.replaceOptionGroups(
      this.token(cookie),
      id,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, result.productVersion);
    return { items: result.items };
  }
}
