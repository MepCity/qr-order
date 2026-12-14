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
  Query,
  Res,
} from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { BranchesService } from './branches.service.js';
import { readCookie } from './cookie.js';
import { requestIdOf, setEtag } from './preconditions.js';

@Controller('v1/admin/branches')
export class BranchesController {
  constructor(
    @Inject(BranchesService) private readonly branches: BranchesService,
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
    return this.branches.list(this.token(cookie), query, requestIdOf(res));
  }

  @Get(':id')
  async get(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const branch = await this.branches.get(this.token(cookie), id, requestIdOf(res));
    setEtag(res, branch.version);
    return branch;
  }

  @Post()
  @HttpCode(201)
  async create(
    @Headers('cookie') cookie: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const branch = await this.branches.create(this.token(cookie), body, key, requestIdOf(res));
    setEtag(res, branch.version);
    return branch;
  }

  @Patch(':id')
  async update(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const branch = await this.branches.update(
      this.token(cookie),
      id,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, branch.version);
    return branch;
  }

  @Post(':id/archive')
  @HttpCode(200)
  async archive(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const branch = await this.branches.archive(this.token(cookie), id, ifMatch, requestIdOf(res));
    setEtag(res, branch.version);
    return branch;
  }

  @Post(':id/restore')
  @HttpCode(200)
  async restore(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const branch = await this.branches.restore(this.token(cookie), id, ifMatch, requestIdOf(res));
    setEtag(res, branch.version);
    return branch;
  }
}
