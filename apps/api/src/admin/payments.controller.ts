import type { ServerResponse } from 'node:http';
import { Controller, Get, Headers, Inject, Param, Query, Res } from '@nestjs/common';
import type { StaffCookieConfig } from '../config.js';
import { STAFF_COOKIE } from './admin-auth.controller.js';
import { readCookie } from './cookie.js';
import { AdminPaymentsService } from './payments.service.js';
import { wantsCsv } from './payments-validation.js';
import { requestIdOf, setEtag } from './preconditions.js';

@Controller('v1/admin')
export class AdminPaymentsController {
  constructor(
    @Inject(AdminPaymentsService) private readonly payments: AdminPaymentsService,
    @Inject(STAFF_COOKIE) private readonly cookie: StaffCookieConfig,
  ) {}

  private token(header: string | undefined) {
    return readCookie(header, this.cookie.name);
  }

  @Get('branches/:id/payments')
  listBranchPayments(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.payments.listBranchPayments(this.token(cookie), id, query, requestIdOf(res));
  }

  @Get('payments/:id')
  async paymentDetail(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    const detail = await this.payments.paymentDetail(this.token(cookie), id, requestIdOf(res));
    setEtag(res, detail.version);
    return detail;
  }

  @Get('branches/:id/day-report')
  async dayReport(
    @Headers('cookie') cookie: string | undefined,
    @Headers('accept') accept: string | undefined,
    @Param('id') id: string,
    @Query() query: unknown,
    @Res() res: ServerResponse,
  ) {
    const result = await this.payments.dayReport(this.token(cookie), id, query, requestIdOf(res));
    if (wantsCsv(accept)) {
      this.sendCsv(res, result.fileName, result.csv());
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(result.report));
  }

  @Get('branches/:id/day-report.csv')
  async dayReportCsv(
    @Headers('cookie') cookie: string | undefined,
    @Param('id') id: string,
    @Query() query: unknown,
    @Res() res: ServerResponse,
  ) {
    const result = await this.payments.dayReport(this.token(cookie), id, query, requestIdOf(res));
    this.sendCsv(res, result.fileName, result.csv());
  }

  @Get('findings')
  listFindings(
    @Headers('cookie') cookie: string | undefined,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.payments.listFindings(this.token(cookie), query, requestIdOf(res));
  }

  private sendCsv(res: ServerResponse, fileName: string, body: string): void {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.end(body);
  }
}
