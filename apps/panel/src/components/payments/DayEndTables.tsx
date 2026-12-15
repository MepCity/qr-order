'use client';

import { useI18n } from '../../i18n/context';
import type {
  DayReportCapturesDto,
  DayReportRefundDto,
  DayReportSettlementDto,
} from '../../lib/payment-types';
import ui from '../ui.module.css';

function methodLabel(i18n: ReturnType<typeof useI18n>['i18n'], method: string): string {
  if (method === 'CASH' || method === 'CARD_TERMINAL' || method === 'OTHER') {
    return i18n.t(`ops.settlement.${method}`);
  }
  if (method === 'ONLINE') return i18n.t('dayEnd.source.PROVIDER');
  return method;
}

function sourceLabel(i18n: ReturnType<typeof useI18n>['i18n'], source: string): string {
  if (source === 'PROVIDER') return i18n.t('dayEnd.source.PROVIDER');
  if (source === 'MANUAL') return i18n.t('dayEnd.source.MANUAL');
  return source;
}

export function DayEndCapturesTable({
  captures,
}: {
  readonly captures: readonly DayReportCapturesDto[];
}) {
  const { i18n } = useI18n();
  if (captures.length === 0) {
    return <p className={ui.muted}>{i18n.t('dayEnd.capturesEmpty')}</p>;
  }
  return (
    <div className={ui.tableWrap}>
      <table className={ui.table} data-testid="day-end-captures">
        <thead>
          <tr>
            <th>{i18n.t('dayEnd.col.currency')}</th>
            <th>{i18n.t('dayEnd.captures.count')}</th>
            <th>{i18n.t('dayEnd.captures.amount')}</th>
            <th>{i18n.t('dayEnd.captures.afterClose')}</th>
            <th>{i18n.t('dayEnd.captures.unallocated')}</th>
          </tr>
        </thead>
        <tbody>
          {captures.map((cap) => (
            <tr key={cap.currency} data-capture-currency={cap.currency}>
              <td>{cap.currency}</td>
              <td data-col="count">{i18n.number(cap.count)}</td>
              <td data-col="amount">{i18n.money(cap.amountMinor, cap.currency)}</td>
              <td data-col="afterClose">{i18n.money(cap.afterCloseMinor, cap.currency)}</td>
              <td data-col="unallocated">{i18n.money(cap.unallocatedMinor, cap.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DayEndSettlementsTable({
  settlements,
}: {
  readonly settlements: readonly DayReportSettlementDto[];
}) {
  const { i18n } = useI18n();
  if (settlements.length === 0) {
    return <p className={ui.muted}>{i18n.t('dayEnd.settlementsEmpty')}</p>;
  }
  return (
    <div className={ui.tableWrap}>
      <table className={ui.table} data-testid="day-end-settlements">
        <thead>
          <tr>
            <th>{i18n.t('dayEnd.col.source')}</th>
            <th>{i18n.t('dayEnd.col.method')}</th>
            <th>{i18n.t('dayEnd.col.currency')}</th>
            <th>{i18n.t('dayEnd.col.afterClose')}</th>
            <th>{i18n.t('dayEnd.col.count')}</th>
            <th>{i18n.t('dayEnd.col.amount')}</th>
          </tr>
        </thead>
        <tbody>
          {settlements.map((row, idx) => (
            <tr
              key={`${row.source}-${row.method}-${row.currency}-${String(row.afterClose)}-${idx}`}
              data-settlement-row={`${row.source}:${row.method}`}
              data-currency={row.currency}
              data-after-close={String(row.afterClose)}
            >
              <td>{sourceLabel(i18n, row.source)}</td>
              <td>{methodLabel(i18n, row.method)}</td>
              <td>{row.currency}</td>
              <td>{row.afterClose ? i18n.t('settings.yes') : i18n.t('settings.no')}</td>
              <td data-col="count">{i18n.number(row.count)}</td>
              <td data-col="amount">{i18n.money(row.amountMinor, row.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DayEndRefundsTable({
  rows,
  testId,
}: {
  readonly rows: readonly DayReportRefundDto[];
  readonly testId: string;
}) {
  const { i18n } = useI18n();
  return (
    <div className={ui.tableWrap}>
      <table className={ui.table} data-testid={testId}>
        <thead>
          <tr>
            <th>{i18n.t('dayEnd.col.source')}</th>
            <th>{i18n.t('dayEnd.col.method')}</th>
            <th>{i18n.t('dayEnd.col.currency')}</th>
            <th>{i18n.t('dayEnd.col.count')}</th>
            <th>{i18n.t('dayEnd.col.amount')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, idx) => (
            <tr
              key={`${row.source}-${row.method}-${row.currency}-${idx}`}
              data-refund-row={`${row.source}:${row.method}`}
              data-currency={row.currency}
            >
              <td>{sourceLabel(i18n, row.source)}</td>
              <td>{methodLabel(i18n, row.method)}</td>
              <td>{row.currency}</td>
              <td data-col="count">{i18n.number(row.count)}</td>
              <td data-col="amount">{i18n.money(row.amountMinor, row.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
