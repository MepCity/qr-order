import type { ServerResponse } from 'node:http';
import {
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { readCookie } from './cookie.js';
import { requestIdOf, setEtag } from './preconditions.js';
import { QrLinksService } from './qr-links.service.js';

@Controller('v1/admin')
export class QrLinksController {
  constructor(
    @Inject(QrLinksService) private readonly qrLinks: QrLinksService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Get('points/:id/qr-links')
  list(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') pointId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.qrLinks.list(this.token(cookie), pointId, requestIdOf(res));
  }

  @Post('points/:id/qr-links')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(
    @Headers('cookie') cookie: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Param('id') pointId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const created = await this.qrLinks.create(
      this.token(cookie),
      pointId,
      idempotencyKey,
      requestIdOf(res),
    );
    setEtag(res, created.version);
    return created;
  }

  @Post('qr-links/:id/revoke')
  @HttpCode(200)
  async revoke(
    @Headers('cookie') cookie: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('id') linkId: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const revoked = await this.qrLinks.revoke(
      this.token(cookie),
      linkId,
      ifMatch,
      requestIdOf(res),
    );
    setEtag(res, revoked.version);
    return revoked;
  }
}
