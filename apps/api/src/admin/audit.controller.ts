import type { ServerResponse } from 'node:http';
import { Controller, Get, Headers, Inject, Query, Res } from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { AuditService } from './audit.service.js';
import { readCookie } from './cookie.js';
import { requestIdOf } from './preconditions.js';

@Controller('v1/admin/audit')
export class AuditController {
  constructor(
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  @Get()
  list(
    @Headers('cookie') cookie: string | undefined,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.audit.list(readCookie(cookie, this.cookie.name), query, requestIdOf(res));
  }
}
