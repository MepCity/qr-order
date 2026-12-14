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
import { StationsService } from './stations.service.js';

@Controller('v1/admin')
export class StationsController {
  constructor(
    @Inject(StationsService) private readonly stations: StationsService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Get('branches/:id/stations')
  list(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.stations.list(this.token(cookie), id, requestIdOf(res));
  }

  @Post('branches/:id/stations')
  @HttpCode(201)
  async create(
    @Headers('cookie') cookie: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const station = await this.stations.create(this.token(cookie), id, body, key, requestIdOf(res));
    setEtag(res, station.version);
    return station;
  }

  @Patch('stations/:id')
  async update(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const station = await this.stations.update(
      this.token(cookie),
      id,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, station.version);
    return station;
  }

  @Post('stations/:id/archive')
  @HttpCode(200)
  async archive(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const station = await this.stations.archive(this.token(cookie), id, ifMatch, requestIdOf(res));
    setEtag(res, station.version);
    return station;
  }

  @Put('branches/:id/station-routes')
  setRoute(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.stations.setRoute(this.token(cookie), id, body, requestIdOf(res));
  }

  @Delete('branches/:id/station-routes')
  deleteRoute(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.stations.deleteRoute(this.token(cookie), id, query, requestIdOf(res));
  }

  @Put('branches/:id/stock-outs/:productId')
  setStockOut(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Param('productId') productId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.stations.setStockOut(this.token(cookie), id, productId, body, requestIdOf(res));
  }

  @Delete('branches/:id/stock-outs/:productId')
  clearStockOut(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Param('productId') productId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.stations.clearStockOut(this.token(cookie), id, productId, requestIdOf(res));
  }
}
