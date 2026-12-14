import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dayReportFileName,
  escapeCsvCell,
  formatDayReportCsv,
  formatMinorUnits,
  type DayReportDto,
} from '../../src/admin/day-report-csv.js';
import {
  businessDaySchema,
  decodeLedgerCursor,
  encodeLedgerCursor,
  paymentListQuery,
} from '../../src/admin/ledger-pages.js';
import {
  dayReportQuery,
  parsePaymentAccountBody,
  wantsCsv,
} from '../../src/admin/payments-validation.js';
import type { Database } from '../../src/database.js';
import { ApiError } from '../../src/errors.js';
import { toErrorResponse } from '../../src/error-response.js';
import { startPaymentBody } from '../../src/guest-payments.js';
import { PayReturnController, payReturnPost } from '../../src/pay-return.js';

describe('day report CSV formatting', () => {
  it('renders minor units with CURRENCY_MINOR_DIGITS without floating-point drift', () => {
    expect(formatMinorUnits(0, 'TRY')).toBe('0.00');
    expect(formatMinorUnits(5, 'TRY')).toBe('0.05');
    expect(formatMinorUnits(18050, 'TRY')).toBe('180.50');
    expect(formatMinorUnits(12345678901234n, 'EUR')).toBe('123456789012.34');
    expect(formatMinorUnits(-5, 'TRY')).toBe('-0.05');
  });

  it('writes the decimal mark asked for, for 0-, 2- and 3-digit currencies', () => {
    expect(formatMinorUnits(18050, 'TRY', ',')).toBe('180,50');
    expect(formatMinorUnits(-18050, 'TRY', ',')).toBe('-180,50');
    // 0 digits (as JPY): no decimal mark at all.
    expect(formatMinorUnits(1500, 'JPY', ',', 0)).toBe('1500');
    expect(formatMinorUnits(-7, 'JPY', '.', 0)).toBe('-7');
    // 3 digits (as KWD): padded to three places.
    expect(formatMinorUnits(1500, 'KWD', ',', 3)).toBe('1,500');
    expect(formatMinorUnits(5, 'KWD', '.', 3)).toBe('0.005');
    expect(formatMinorUnits(-12345, 'KWD', ',', 3)).toBe('-12,345');
  });

  it('escapes spreadsheet formulas (=, +, -, @, tab, CR) and CSV delimiters', () => {
    expect(escapeCsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(escapeCsvCell('+1+1')).toBe("'+1+1");
    expect(escapeCsvCell('-100')).toBe("'-100");
    expect(escapeCsvCell('@cmd')).toBe("'@cmd");
    expect(escapeCsvCell('=1;2')).toBe('"\'=1;2"');
    expect(escapeCsvCell('a"b;c')).toBe('"a""b;c"');
    expect(escapeCsvCell('Normal Branch')).toBe('Normal Branch');
    // A leading tab or carriage return is a formula lead too; a CR anywhere forces quoting.
    expect(escapeCsvCell('\tx')).toBe("'\tx");
    expect(escapeCsvCell('\r=1')).toBe('"\'\r=1"');
    expect(escapeCsvCell('a\rb')).toBe('"a\rb"');
    expect(escapeCsvCell('a\nb')).toBe('"a\nb"');
    // The separator of the locale decides the quoting.
    expect(escapeCsvCell('a,b', ',')).toBe('"a,b"');
    expect(escapeCsvCell('a,b', ';')).toBe('a,b');
  });

  const report = (): DayReportDto => ({
    branchId: randomUUID(),
    businessDay: '2026-12-14',
    currentBusinessDay: '2026-12-14',
    settlements: [
      {
        source: 'PROVIDER',
        method: 'ONLINE',
        currency: 'TRY',
        afterClose: false,
        count: 2,
        amountMinor: 36000,
      },
      {
        source: 'MANUAL',
        method: 'CASH',
        currency: 'TRY',
        afterClose: true,
        count: 1,
        amountMinor: 5050,
      },
    ],
    payable: [{ currency: 'TRY', amountMinor: 12000 }],
    refundDebt: [{ currency: 'TRY', amountMinor: 2500 }],
    captures: [
      {
        currency: 'TRY',
        count: 2,
        amountMinor: 36000,
        requestedCount: 2,
        requestedMinor: 36000,
        unallocatedMinor: 0,
        afterCloseMinor: 0,
        lateCount: 0,
        mismatchCount: 0,
        otherCurrencyCount: 0,
      },
    ],
    refunds: [
      { source: 'PROVIDER', method: 'ONLINE', currency: 'TRY', count: 1, amountMinor: 10000 },
    ],
    failedRefunds: [],
    pendingPayments: [{ currency: 'TRY', count: 1, amountMinor: 5000 }],
    pendingRefunds: [],
    stuckRefunds: [],
    unallocated: [],
  });

  // Finding 6 (G2b review): amounts are plain numbers in the locale's notation (decimal comma for
  // tr), so the expectations moved from 360.00 to 360,00; text cells keep their escaping.
  it('writes UTF-8 BOM, semicolon columns, decimal commas and formula-safe branch name (tr)', () => {
    const csv = formatDayReportCsv(report(), '=HYPERLINK("http://evil.example","click")');
    expect(csv.startsWith('\uFEFFsection;key;source;method;currency;count;amount;note\r\n')).toBe(
      true,
    );
    expect(csv).toContain('"\'=HYPERLINK(""http://evil.example"",""click"")"');
    expect(csv).toContain('SETTLEMENT;in_visit;PROVIDER;ONLINE;TRY;2;360,00;');
    expect(csv).toContain('SETTLEMENT;after_close;MANUAL;CASH;TRY;1;50,50;');
    expect(csv).toContain('REFUND;completed;PROVIDER;ONLINE;TRY;1;100,00;');
    expect(csv).toContain('BALANCE;payable;;;TRY;;120,00;');
    expect(csv).toContain('BALANCE;refund_debt;;;TRY;;25,00;');
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('writes commas and decimal points for en, and keeps a negative amount a number', () => {
    const negative: DayReportDto = {
      ...report(),
      payable: [{ currency: 'TRY', amountMinor: -12000 }],
    };
    const csv = formatDayReportCsv(negative, 'Kadıköy, Moda', 'en');
    expect(csv.startsWith('\uFEFFsection,key,source,method,currency,count,amount,note\r\n')).toBe(
      true,
    );
    expect(csv).toContain('META,branch,,,,,,"Kadıköy, Moda"');
    expect(csv).toContain('SETTLEMENT,in_visit,PROVIDER,ONLINE,TRY,2,360.00,');
    expect(csv).toContain('BALANCE,payable,,,TRY,,-120.00,');
    expect(csv).not.toContain("'-120");
    const tr = formatDayReportCsv(negative, 'Moda', 'tr');
    expect(tr).toContain('BALANCE;payable;;;TRY;;-120,00;');
    expect(tr).not.toContain("'-120");
  });

  it('keeps 100 TRY and 50 EUR as separate rows across every section (F-3)', () => {
    const mixed: DayReportDto = {
      branchId: randomUUID(),
      businessDay: '2026-12-14',
      currentBusinessDay: '2026-12-14',
      settlements: [
        {
          source: 'MANUAL',
          method: 'CASH',
          currency: 'EUR',
          afterClose: false,
          count: 1,
          amountMinor: 5000,
        },
        {
          source: 'MANUAL',
          method: 'CASH',
          currency: 'TRY',
          afterClose: false,
          count: 1,
          amountMinor: 10000,
        },
      ],
      payable: [
        { currency: 'EUR', amountMinor: 5000 },
        { currency: 'TRY', amountMinor: 10000 },
      ],
      refundDebt: [
        { currency: 'EUR', amountMinor: 2000 },
        { currency: 'TRY', amountMinor: 4000 },
      ],
      captures: [
        {
          currency: 'EUR',
          count: 2,
          amountMinor: 15000,
          requestedCount: 1,
          requestedMinor: 10000,
          unallocatedMinor: 5000,
          afterCloseMinor: 0,
          lateCount: 0,
          mismatchCount: 1,
          otherCurrencyCount: 1,
        },
        {
          currency: 'TRY',
          count: 1,
          amountMinor: 10000,
          requestedCount: 1,
          requestedMinor: 10000,
          unallocatedMinor: 0,
          afterCloseMinor: 0,
          lateCount: 0,
          mismatchCount: 0,
          otherCurrencyCount: 0,
        },
      ],
      refunds: [
        { source: 'PROVIDER', method: 'ONLINE', currency: 'EUR', count: 1, amountMinor: 5000 },
        { source: 'MANUAL', method: 'CASH', currency: 'TRY', count: 1, amountMinor: 10000 },
      ],
      failedRefunds: [
        { source: 'PROVIDER', method: 'ONLINE', currency: 'EUR', count: 1, amountMinor: 1500 },
      ],
      pendingPayments: [
        { currency: 'EUR', count: 1, amountMinor: 5000 },
        { currency: 'TRY', count: 1, amountMinor: 10000 },
      ],
      pendingRefunds: [
        { currency: 'EUR', state: 'REQUESTED', count: 1, amountMinor: 5000 },
        { currency: 'TRY', state: 'UNKNOWN', count: 1, amountMinor: 10000 },
      ],
      stuckRefunds: [
        {
          refundId: 'ref-eur',
          paymentId: 'pay-eur',
          amountMinor: 5000,
          currency: 'EUR',
          completedAt: '2026-12-14T10:00:00Z',
        },
      ],
      unallocated: [{ paymentId: 'pay-eur', amountMinor: 5000, currency: 'EUR' }],
    };
    const csv = formatDayReportCsv(mixed, 'Moda', 'tr');
    expect(csv).toContain('SETTLEMENT;in_visit;MANUAL;CASH;EUR;1;50,00;');
    expect(csv).toContain('SETTLEMENT;in_visit;MANUAL;CASH;TRY;1;100,00;');
    expect(csv).toContain('CAPTURES;captured;PROVIDER;ONLINE;EUR;2;150,00;');
    expect(csv).toContain('CAPTURES;requested;PROVIDER;ONLINE;EUR;1;100,00;');
    expect(csv).toContain('CAPTURES;other_currency;PROVIDER;ONLINE;EUR;1;;');
    expect(csv).toContain('CAPTURES;captured;PROVIDER;ONLINE;TRY;1;100,00;');
    expect(csv).toContain('CAPTURES;requested;PROVIDER;ONLINE;TRY;1;100,00;');
    expect(csv).toContain('REFUND;completed;PROVIDER;ONLINE;EUR;1;50,00;');
    expect(csv).toContain('REFUND;completed;MANUAL;CASH;TRY;1;100,00;');
    expect(csv).toContain('REFUND;failed;PROVIDER;ONLINE;EUR;1;15,00;');
    expect(csv).toContain('BALANCE;payable;;;EUR;;50,00;');
    expect(csv).toContain('BALANCE;payable;;;TRY;;100,00;');
    expect(csv).toContain('BALANCE;refund_debt;;;EUR;;20,00;');
    expect(csv).toContain('BALANCE;refund_debt;;;TRY;;40,00;');
    expect(csv).toContain('PENDING;payments;PROVIDER;ONLINE;EUR;1;50,00;');
    expect(csv).toContain('PENDING;payments;PROVIDER;ONLINE;TRY;1;100,00;');
    expect(csv).toContain('PENDING;refunds_requested;PROVIDER;ONLINE;EUR;1;50,00;');
    expect(csv).toContain('PENDING;refunds_unknown;PROVIDER;ONLINE;TRY;1;100,00;');
    expect(csv).toContain('STUCK_REFUND;ref-eur;PROVIDER;ONLINE;EUR;1;50,00;pay-eur');
    expect(csv).toContain('UNALLOCATED;pay-eur;PROVIDER;ONLINE;EUR;1;50,00;');
  });

  it('names the file after the branch and the day', () => {
    expect(dayReportFileName('Kadıköy Şube', '2026-12-14')).toBe(
      'day-report-kadikoy-sube-2026-12-14.csv',
    );
    expect(dayReportFileName('ÇAĞ / Üst Kat', '2026-12-14')).toBe(
      'day-report-cag-ust-kat-2026-12-14.csv',
    );
    expect(dayReportFileName('Café Résumé', '2026-12-14')).toBe(
      'day-report-cafe-resume-2026-12-14.csv',
    );
    expect(dayReportFileName('"; rm -rf', '2026-12-14')).toBe('day-report-rm-rf-2026-12-14.csv');
    expect(dayReportFileName('☕☕', '2026-12-14')).toBe('day-report-branch-2026-12-14.csv');
    expect(dayReportFileName('x'.repeat(80), '2026-12-14')).toBe(
      `day-report-${'x'.repeat(40)}-2026-12-14.csv`,
    );
  });

  it('reads the locale of the export: tr by default, en, nothing else', () => {
    expect(dayReportQuery.parse({ day: '2026-12-14' })).toEqual({
      day: '2026-12-14',
      locale: 'tr',
    });
    expect(dayReportQuery.parse({ day: '2026-12-14', locale: 'en' }).locale).toBe('en');
    expect(dayReportQuery.safeParse({ day: '2026-12-14', locale: 'de' }).success).toBe(false);
  });
});

describe('payment account validation', () => {
  const validMerchant = 'sim_AbCdEfGh12345678';
  const validSecret = 'A'.repeat(43);

  it('accepts valid SIMULATOR TEST credentials with optional distinct buyerFields', () => {
    expect(
      parsePaymentAccountBody({
        provider: 'SIMULATOR',
        mode: 'TEST',
        credential: { merchantId: validMerchant, secret: validSecret },
      }),
    ).toEqual({
      provider: 'SIMULATOR',
      mode: 'TEST',
      credential: { merchantId: validMerchant, secret: validSecret },
    });
    expect(
      parsePaymentAccountBody({
        provider: 'SIMULATOR',
        mode: 'TEST',
        credential: {
          merchantId: validMerchant,
          secret: validSecret,
          buyerFields: ['name', 'email'],
        },
      }),
    ).toMatchObject({ credential: { buyerFields: ['name', 'email'] } });
  });

  it('never reflects credential values or keys in validation errors', () => {
    const marker = 'MARKER_SECRET_VALUE_9911';
    for (const bad of [
      {
        provider: 'SIMULATOR',
        mode: 'LIVE',
        credential: { merchantId: validMerchant, secret: marker },
      },
      { provider: 'SIMULATOR', mode: 'TEST', credential: { merchantId: marker, secret: marker } },
      {
        provider: 'SIMULATOR',
        mode: 'TEST',
        credential: { merchantId: validMerchant, secret: validSecret, [marker]: marker },
      },
      {
        provider: 'SIMULATOR',
        mode: 'TEST',
        credential: { merchantId: validMerchant, secret: validSecret, buyerFields: [marker] },
      },
    ]) {
      let thrown: unknown;
      try {
        parsePaymentAccountBody(bad);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ApiError);
      expect((thrown as ApiError).status).toBe(400);
      expect(JSON.stringify(toErrorResponse(thrown).body)).not.toContain(marker);
    }
  });
});

describe('guest startPaymentBody validation', () => {
  it('enforces roundId iff scope is ROUND and refuses client-supplied sealed blobs', () => {
    expect(startPaymentBody.safeParse({ scope: 'OWN' }).success).toBe(true);
    expect(startPaymentBody.safeParse({ scope: 'ROUND', roundId: randomUUID() }).success).toBe(
      true,
    );
    expect(startPaymentBody.safeParse({ scope: 'ROUND' }).success).toBe(false);
    expect(startPaymentBody.safeParse({ scope: 'OWN', roundId: randomUUID() }).success).toBe(false);
    expect(
      startPaymentBody.safeParse({ scope: 'OWN', buyerSealed: 'deadbeef', buyerKeyVersion: 1 })
        .success,
    ).toBe(false);
    expect(startPaymentBody.safeParse({ scope: 'OWN', buyer_sealed: 'deadbeef' }).success).toBe(
      false,
    );
  });
});

describe('ledger cursors, calendar days and CSV negotiation', () => {
  it('round-trips ledger cursors and refuses tampered ones', () => {
    const id = randomUUID();
    const ts = '2026-12-14T15:00:00.123456+00:00';
    const cursor = encodeLedgerCursor(ts, id);
    expect(decodeLedgerCursor(cursor)).toEqual({ createdAt: ts, id });
    for (const bad of ['not-base64!', Buffer.from('{}').toString('base64url')]) {
      expect(() => decodeLedgerCursor(bad)).toThrow(ApiError);
    }
  });

  it('reads the payment state filter, repeated or comma-separated, known states only', () => {
    expect(paymentListQuery.parse({}).state).toBeUndefined();
    expect(paymentListQuery.parse({ state: 'CAPTURED' }).state).toEqual(['CAPTURED']);
    expect(paymentListQuery.parse({ state: 'CREATED,PENDING' }).state).toEqual([
      'CREATED',
      'PENDING',
    ]);
    expect(paymentListQuery.parse({ state: ['FAILED', 'EXPIRED,FAILED'] }).state).toEqual([
      'FAILED',
      'EXPIRED',
    ]);
    for (const bad of ['', 'captured', 'NOPE', 'CAPTURED,', ['CAPTURED', ''], 'A'.repeat(200)])
      expect(paymentListQuery.safeParse({ state: bad }).success).toBe(false);
  });

  it('accepts real YYYY-MM-DD dates and refuses impossible ones', () => {
    expect(businessDaySchema.safeParse('2026-12-14').success).toBe(true);
    expect(businessDaySchema.safeParse('2024-02-29').success).toBe(true);
    expect(businessDaySchema.safeParse('2026-02-29').success).toBe(false);
    expect(businessDaySchema.safeParse('2026-13-01').success).toBe(false);
  });

  it('negotiates CSV only when text/csv is explicitly requested', () => {
    expect(wantsCsv(undefined)).toBe(false);
    expect(wantsCsv('*/*')).toBe(false);
    expect(wantsCsv('application/json')).toBe(false);
    expect(wantsCsv('text/csv')).toBe(true);
    expect(wantsCsv('text/csv; charset=utf-8')).toBe(true);
    expect(wantsCsv('text/csv;q=0.9, application/json;q=0.5')).toBe(true);
    expect(wantsCsv('text/csv;q=0.5, application/json;q=0.9')).toBe(false);
    expect(wantsCsv('text/csv;q=0')).toBe(false);
  });
});

describe('payReturnPost middleware', () => {
  const code = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg';
  let server: Server;
  let origin = '';
  let unconfiguredServer: Server;
  let unconfiguredOrigin = '';

  const mount = (returnBase: string | null) => {
    const mw = payReturnPost(returnBase);
    return createServer((req, res) =>
      mw(req, res, (error) => {
        const { status, body } = toErrorResponse(error ?? new ApiError(404, 'NOT_FOUND'));
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      }),
    );
  };

  beforeAll(async () => {
    server = mount('https://storefront.example');
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    unconfiguredServer = mount(null);
    await new Promise<void>((resolve) => unconfiguredServer.listen(0, '127.0.0.1', resolve));
    unconfiguredOrigin = `http://127.0.0.1:${(unconfiguredServer.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    unconfiguredServer.closeAllConnections();
    await Promise.all([
      new Promise((resolve) => server.close(resolve)),
      new Promise((resolve) => unconfiguredServer.close(resolve)),
    ]);
  });

  it('ignores POST form body and redirects 303 to configured return base, never Host', async () => {
    const res = await fetch(`${origin}/v1/pay/${code}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        host: 'evil.example',
      },
      body: 'status=success&token=provider-form-payload',
      redirect: 'manual',
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`https://storefront.example/odeme/${code}`);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('rejects malformed return codes with 400 and answers 503 when return base is unset', async () => {
    const bad = await fetch(`${origin}/v1/pay/too-short`, { method: 'POST', redirect: 'manual' });
    expect(bad.status).toBe(400);
    const off = await fetch(`${unconfiguredOrigin}/v1/pay/${code}`, {
      method: 'POST',
      redirect: 'manual',
    });
    expect(off.status).toBe(503);
    expect(await off.json()).toEqual({ statusCode: 503, message: 'PAYMENTS_UNAVAILABLE' });
  });
});

describe('GET /v1/pay/{code} before the database', () => {
  const code = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg';
  const calls: string[] = [];
  const store = {
    withoutTenant: () => {
      calls.push('withoutTenant');
      return Promise.reject(new Error('no database here'));
    },
    atPoint: () => {
      calls.push('atPoint');
      return Promise.reject(new Error('no database here'));
    },
  } as unknown as Database;
  const controller = new PayReturnController(store);
  const res = {} as never;

  it('refuses a malformed code, and one header without the other, without a database call', async () => {
    for (const bad of ['', 'short', code + 'x', code.slice(0, 42) + '!', code.slice(0, 42) + '/'])
      await expect(
        controller.check(bad, undefined, undefined, undefined, res),
      ).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    await expect(controller.check('short', 'Bearer x', 'qr', undefined, res)).rejects.toMatchObject(
      {
        status: 400,
      },
    );
    await expect(
      controller.check(code, 'Bearer x', undefined, undefined, res),
    ).rejects.toMatchObject({ status: 401, code: 'SESSION_REQUIRED' });
    await expect(controller.check(code, undefined, 'qr', undefined, res)).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_REQUIRED',
    });
    expect(calls).toEqual([]);
  });

  it('looks a well-formed code up without a tenant when no session is sent', async () => {
    await expect(controller.check(code, undefined, undefined, undefined, res)).rejects.toThrow(
      'no database here',
    );
    await expect(controller.check(code, 'Bearer x', 'qr', undefined, res)).rejects.toThrow(
      'no database here',
    );
    expect(calls).toEqual(['withoutTenant', 'atPoint']);
  });
});
