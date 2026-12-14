import type { IncomingMessage, ServerResponse } from 'node:http';
import { Controller, Get, Headers, Inject, Param, Query, Req, Res } from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { BoardsService } from './boards.service.js';
import { readCookie } from './cookie.js';
import { FeedStreamService } from './feed-stream.service.js';
import { requestIdOf } from './preconditions.js';

@Controller('v1/admin/branches')
export class BoardsController {
  constructor(
    @Inject(BoardsService) private readonly boards: BoardsService,
    @Inject(FeedStreamService) private readonly stream: FeedStreamService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Get(':id/board')
  board(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.boards.stationBoard(this.token(cookie), id, query, requestIdOf(res));
  }

  @Get(':id/pass')
  pass(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.boards.passBoard(this.token(cookie), id, requestIdOf(res));
  }

  @Get(':id/inbox')
  inbox(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.boards.inbox(this.token(cookie), id, requestIdOf(res));
  }

  @Get(':id/feed')
  feed(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.boards.feed(this.token(cookie), id, query, requestIdOf(res));
  }

  @Get(':id/stream')
  streamFeed(
    @Headers('cookie') cookie: string | undefined,
    @Headers('last-event-id') lastEventId: string | undefined,
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() req: IncomingMessage,
    @Res() res: ServerResponse,
  ) {
    return this.stream.open(req, res, this.token(cookie), id, query, lastEventId, requestIdOf(res));
  }
}
