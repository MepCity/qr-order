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
import { OptionChoicesService } from './option-choices.service.js';
import { OptionGroupsService } from './option-groups.service.js';
import { requestIdOf, setEtag } from './preconditions.js';

@Controller('v1/admin/option-groups')
export class OptionGroupsController {
  constructor(
    @Inject(OptionGroupsService) private readonly groups: OptionGroupsService,
    @Inject(OptionChoicesService) private readonly choices: OptionChoicesService,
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
    return this.groups.list(this.token(cookie), query, requestIdOf(res));
  }

  @Get(':id')
  async get(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const group = await this.groups.get(this.token(cookie), id, requestIdOf(res));
    setEtag(res, group.version);
    return group;
  }

  @Post()
  @HttpCode(201)
  async create(
    @Headers('cookie') cookie: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const group = await this.groups.create(this.token(cookie), body, key, requestIdOf(res));
    setEtag(res, group.version);
    return group;
  }

  @Patch(':id')
  async update(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const group = await this.groups.update(this.token(cookie), id, ifMatch, body, requestIdOf(res));
    setEtag(res, group.version);
    return group;
  }

  @Post(':id/archive')
  @HttpCode(200)
  async archive(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const group = await this.groups.archive(this.token(cookie), id, ifMatch, requestIdOf(res));
    setEtag(res, group.version);
    return group;
  }

  @Post(':id/restore')
  @HttpCode(200)
  async restore(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const group = await this.groups.restore(this.token(cookie), id, ifMatch, requestIdOf(res));
    setEtag(res, group.version);
    return group;
  }

  @Get(':groupId/choices')
  listChoices(
    @Headers('cookie') cookie: string | undefined,
    @Param('groupId') groupId: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.choices.list(this.token(cookie), groupId, query, requestIdOf(res));
  }

  @Post(':groupId/choices')
  @HttpCode(201)
  async createChoice(
    @Headers('cookie') cookie: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Param('groupId') groupId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const choice = await this.choices.create(
      this.token(cookie),
      groupId,
      body,
      key,
      requestIdOf(res),
    );
    setEtag(res, choice.version);
    return choice;
  }

  @Put(':groupId/choices/order')
  reorderChoices(
    @Headers('cookie') cookie: string | undefined,
    @Param('groupId') groupId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.choices.reorder(this.token(cookie), groupId, body, requestIdOf(res));
  }

  @Get(':groupId/choices/:choiceId')
  async getChoice(
    @Headers('cookie') cookie: string | undefined,
    @Param('groupId') groupId: string,
    @Param('choiceId') choiceId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const choice = await this.choices.get(this.token(cookie), groupId, choiceId, requestIdOf(res));
    setEtag(res, choice.version);
    return choice;
  }

  @Patch(':groupId/choices/:choiceId')
  async updateChoice(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('groupId') groupId: string,
    @Param('choiceId') choiceId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const choice = await this.choices.update(
      this.token(cookie),
      groupId,
      choiceId,
      ifMatch,
      body,
      requestIdOf(res),
    );
    setEtag(res, choice.version);
    return choice;
  }

  @Post(':groupId/choices/:choiceId/archive')
  @HttpCode(200)
  async archiveChoice(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('groupId') groupId: string,
    @Param('choiceId') choiceId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const choice = await this.choices.archive(
      this.token(cookie),
      groupId,
      choiceId,
      ifMatch,
      requestIdOf(res),
    );
    setEtag(res, choice.version);
    return choice;
  }

  @Post(':groupId/choices/:choiceId/restore')
  @HttpCode(200)
  async restoreChoice(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('groupId') groupId: string,
    @Param('choiceId') choiceId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const choice = await this.choices.restore(
      this.token(cookie),
      groupId,
      choiceId,
      ifMatch,
      requestIdOf(res),
    );
    setEtag(res, choice.version);
    return choice;
  }
}
