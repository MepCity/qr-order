import { CURRENCIES, CURRENCY_MINOR_DIGITS, type Currency } from '@qr/domain';

export interface DayReportSettlementDto {
  readonly source: string;
  readonly method: string;
  readonly currency: string;
  readonly afterClose: boolean;
  readonly count: number;
  readonly amountMinor: number;
}

export interface DayReportBalanceDto {
  readonly currency: string;
  readonly amountMinor: number;
}

export interface DayReportRefundDto {
  readonly source: string;
  readonly method: string;
  readonly currency: string;
  readonly count: number;
  readonly amountMinor: number;
}

export interface DayReportCapturesDto {
  readonly currency: string;
  readonly count: number;
  readonly amountMinor: number;
  readonly requestedCount: number;
  readonly requestedMinor: number;
  readonly unallocatedMinor: number;
  readonly afterCloseMinor: number;
  readonly lateCount: number;
  readonly mismatchCount: number;
  readonly otherCurrencyCount: number;
}

export interface DayReportPendingPaymentDto {
  readonly currency: string;
  readonly count: number;
  readonly amountMinor: number;
}

export interface DayReportPendingRefundDto {
  readonly currency: string;
  readonly state: string;
  readonly count: number;
  readonly amountMinor: number;
}

export interface DayReportStuckRefundDto {
  readonly refundId: string;
  readonly paymentId: string | null;
  readonly amountMinor: number;
  readonly currency: string;
  readonly completedAt: string;
}

export interface DayReportUnallocatedDto {
  readonly paymentId: string;
  readonly amountMinor: number;
  readonly currency: string;
}

export interface DayReportDto {
  readonly branchId: string;
  readonly businessDay: string;
  /** The branch's business day now (the report's day when `day` was omitted). */
  readonly currentBusinessDay: string;
  readonly settlements: readonly DayReportSettlementDto[];
  readonly payable: readonly DayReportBalanceDto[];
  readonly refundDebt: readonly DayReportBalanceDto[];
  readonly captures: readonly DayReportCapturesDto[];
  readonly refunds: readonly DayReportRefundDto[];
  readonly failedRefunds: readonly DayReportRefundDto[];
  readonly pendingPayments: readonly DayReportPendingPaymentDto[];
  readonly pendingRefunds: readonly DayReportPendingRefundDto[];
  readonly stuckRefunds: readonly DayReportStuckRefundDto[];
  readonly unallocated: readonly DayReportUnallocatedDto[];
}

/** The CSV dialects of the day-end export (`?locale=`): what a spreadsheet of that locale reads. */
export const CSV_LOCALES = ['tr', 'en'] as const;
export type CsvLocale = (typeof CSV_LOCALES)[number];

const DIALECTS: Readonly<Record<CsvLocale, { separator: string; decimal: string }>> = {
  // Turkish spreadsheets: decimal comma, so the list separator is a semicolon.
  tr: { separator: ';', decimal: ',' },
  en: { separator: ',', decimal: '.' },
};

/** A money cell: written as a plain number of the currency's units, never as text. */
interface Amount {
  readonly minor: number | bigint;
  readonly currency: string;
}
type Cell = string | number | Amount;

const FORMULA_LEAD = /^[=+\-@\t\r]/;

const minorDigitsOf = (currency: string): number =>
  (CURRENCIES as readonly string[]).includes(currency)
    ? CURRENCY_MINOR_DIGITS[currency as Currency]
    : 2;

/**
 * Formats integer minor units as a fixed-scale decimal without floating-point rounding, with
 * `decimal` as the decimal mark. `digits` defaults to the currency's (`CURRENCY_MINOR_DIGITS`, 2
 * for an unknown code); ISO 4217 also has 0- and 3-digit currencies.
 */
export function formatMinorUnits(
  amountMinor: number | bigint,
  currency: string,
  decimal = '.',
  digits = minorDigitsOf(currency),
): string {
  const raw = typeof amountMinor === 'bigint' ? amountMinor : BigInt(Math.trunc(amountMinor));
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const sign = negative ? '-' : '';
  if (digits === 0) return sign + abs.toString();
  const padded = abs.toString().padStart(digits + 1, '0');
  return `${sign}${padded.slice(0, -digits)}${decimal}${padded.slice(-digits)}`;
}

/**
 * Escapes one text cell: a cell a spreadsheet would read as a formula (leading `=`, `+`, `-`,
 * `@`, tab or carriage return) gets a leading single quote; a cell with the separator, a quote
 * or a line break is quoted. Only text cells: numbers and amounts are never prefixed, so a
 * negative amount stays a number.
 */
export function escapeCsvCell(value: string, separator = ';'): string {
  const text = FORMULA_LEAD.test(value) ? "'" + value : value;
  if (text.includes(separator) || /["\r\n]/.test(text))
    return '"' + text.replaceAll('"', '""') + '"';
  return text;
}

function renderCell(cell: Cell, locale: CsvLocale): string {
  const { separator, decimal } = DIALECTS[locale];
  if (typeof cell === 'number') return String(cell);
  if (typeof cell === 'string') return escapeCsvCell(cell, separator);
  const amount = formatMinorUnits(cell.minor, cell.currency, decimal);
  return amount.includes(separator) ? `"${amount}"` : amount;
}

/**
 * Renders a day-end report as UTF-8 CSV with BOM and CRLF lines in the dialect of `locale` (tr:
 * `;` and decimal comma; en: `,` and decimal point). Amounts are numbers in the currency's units
 * (`CURRENCY_MINOR_DIGITS`); text cells are escaped against formula injection.
 */
export function formatDayReportCsv(
  report: DayReportDto,
  branchName: string,
  locale: CsvLocale = 'tr',
): string {
  const money = (minor: number, currency: string): Amount => ({ minor, currency });
  const row = (cells: readonly Cell[]) =>
    cells.map((cell) => renderCell(cell, locale)).join(DIALECTS[locale].separator);
  const lines: string[] = [
    row(['section', 'key', 'source', 'method', 'currency', 'count', 'amount', 'note']),
    row(['META', 'branch', '', '', '', '', '', branchName]),
    row(['META', 'businessDay', '', '', '', '', '', report.businessDay]),
  ];
  for (const s of report.settlements) {
    lines.push(
      row([
        'SETTLEMENT',
        s.afterClose ? 'after_close' : 'in_visit',
        s.source,
        s.method,
        s.currency,
        s.count,
        money(s.amountMinor, s.currency),
        '',
      ]),
    );
  }
  for (const c of report.captures) {
    lines.push(
      row([
        'CAPTURES',
        'captured',
        'PROVIDER',
        'ONLINE',
        c.currency,
        c.count,
        money(c.amountMinor, c.currency),
        '',
      ]),
      row([
        'CAPTURES',
        'requested',
        'PROVIDER',
        'ONLINE',
        c.currency,
        c.requestedCount,
        money(c.requestedMinor, c.currency),
        '',
      ]),
      row([
        'CAPTURES',
        'unallocated',
        'PROVIDER',
        'ONLINE',
        c.currency,
        '',
        money(c.unallocatedMinor, c.currency),
        '',
      ]),
      row([
        'CAPTURES',
        'after_close',
        'PROVIDER',
        'ONLINE',
        c.currency,
        '',
        money(c.afterCloseMinor, c.currency),
        '',
      ]),
      row(['CAPTURES', 'late', 'PROVIDER', 'ONLINE', c.currency, c.lateCount, '', '']),
      row(['CAPTURES', 'mismatch', 'PROVIDER', 'ONLINE', c.currency, c.mismatchCount, '', '']),
      row([
        'CAPTURES',
        'other_currency',
        'PROVIDER',
        'ONLINE',
        c.currency,
        c.otherCurrencyCount,
        '',
        '',
      ]),
    );
  }
  for (const r of report.refunds) {
    lines.push(
      row([
        'REFUND',
        'completed',
        r.source,
        r.method,
        r.currency,
        r.count,
        money(r.amountMinor, r.currency),
        '',
      ]),
    );
  }
  for (const r of report.failedRefunds) {
    lines.push(
      row([
        'REFUND',
        'failed',
        r.source,
        r.method,
        r.currency,
        r.count,
        money(r.amountMinor, r.currency),
        '',
      ]),
    );
  }
  for (const b of report.payable) {
    lines.push(
      row(['BALANCE', 'payable', '', '', b.currency, '', money(b.amountMinor, b.currency), '']),
    );
  }
  for (const b of report.refundDebt) {
    lines.push(
      row(['BALANCE', 'refund_debt', '', '', b.currency, '', money(b.amountMinor, b.currency), '']),
    );
  }
  for (const p of report.pendingPayments) {
    lines.push(
      row([
        'PENDING',
        'payments',
        'PROVIDER',
        'ONLINE',
        p.currency,
        p.count,
        money(p.amountMinor, p.currency),
        '',
      ]),
    );
  }
  for (const p of report.pendingRefunds) {
    lines.push(
      row([
        'PENDING',
        `refunds_${p.state.toLowerCase()}`,
        'PROVIDER',
        'ONLINE',
        p.currency,
        p.count,
        money(p.amountMinor, p.currency),
        '',
      ]),
    );
  }
  for (const s of report.stuckRefunds) {
    lines.push(
      row([
        'STUCK_REFUND',
        s.refundId,
        'PROVIDER',
        'ONLINE',
        s.currency,
        1,
        money(s.amountMinor, s.currency),
        s.paymentId ?? '',
      ]),
    );
  }
  for (const u of report.unallocated) {
    lines.push(
      row([
        'UNALLOCATED',
        u.paymentId,
        'PROVIDER',
        'ONLINE',
        u.currency,
        1,
        money(u.amountMinor, u.currency),
        '',
      ]),
    );
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

const TRANSLITERATION: Readonly<Record<string, string>> = {
  ç: 'c',
  ğ: 'g',
  ı: 'i',
  ö: 'o',
  ş: 's',
  ü: 'u',
};

/**
 * The export's file name: `day-report-<branch slug>-<day>.csv`. The slug is the branch name in
 * lower-case ASCII (Turkish letters transliterated, everything else a hyphen), at most 40
 * characters; `branch` when nothing is left.
 */
export function dayReportFileName(branchName: string, day: string): string {
  const slug = branchName
    .toLocaleLowerCase('tr')
    .replace(/[çğıöşü]/g, (ch) => TRANSLITERATION[ch] ?? '-')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return `day-report-${slug || 'branch'}-${day}.csv`;
}
