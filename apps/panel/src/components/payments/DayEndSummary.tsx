'use client';

import type { Currency } from '@qr/domain';
import { useI18n } from '../../i18n/context';
import type { DayReportDto } from '../../lib/payment-types';
import styles from '../operations/Operations.module.css';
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

export function DayEndSummary({ report }: { readonly report: DayReportDto }) {
  const { i18n } = useI18n();
  const c: Currency = report.currency;

  return (
    <div className={ui.stack} data-testid="day-end-summary">
      <section className={`${ui.card} ${ui.stack}`}>
        <h2 className={ui.sectionTitle}>{i18n.t('dayEnd.balancesTitle')}</h2>
        <div className={styles.summaryGrid}>
          <div className={styles.summaryCell}>
            <div className={ui.muted}>{i18n.t('dayEnd.openPayable')}</div>
            <strong data-testid="day-end-open-payable">{i18n.money(report.payableMinor, c)}</strong>
          </div>
          <div className={styles.summaryCell}>
            <div className={ui.muted}>{i18n.t('dayEnd.refundDebt')}</div>
            <strong data-testid="day-end-refund-debt">
              {i18n.money(report.refundDebtMinor, c)}
            </strong>
          </div>
          <div className={styles.summaryCell}>
            <div className={ui.muted}>{i18n.t('dayEnd.pendingPayments')}</div>
            <strong data-testid="day-end-pending-payments">
              {i18n.number(report.pendingPayments.count)} ·{' '}
              {i18n.money(report.pendingPayments.amountMinor, c)}
            </strong>
          </div>
          <div className={styles.summaryCell}>
            <div className={ui.muted}>{i18n.t('dayEnd.pendingRefunds')}</div>
            <strong data-testid="day-end-pending-refunds">
              {i18n.number(report.pendingRefunds.count)} ·{' '}
              {i18n.money(report.pendingRefunds.amountMinor, c)}
            </strong>
          </div>
        </div>
      </section>

      <section className={`${ui.card} ${ui.stack}`}>
        <h2 className={ui.sectionTitle}>{i18n.t('dayEnd.capturesTitle')}</h2>
        <div className={styles.summaryGrid}>
          <div className={styles.summaryCell}>
            <div className={ui.muted}>{i18n.t('dayEnd.captures.count')}</div>
            <strong data-testid="day-end-captures-count">
              {i18n.number(report.captures.count)}
            </strong>
          </div>
          <div className={styles.summaryCell}>
            <div className={ui.muted}>{i18n.t('dayEnd.captures.amount')}</div>
            <strong data-testid="day-end-captures-amount">
              {i18n.money(report.captures.amountMinor, c)}
            </strong>
          </div>
          <div className={styles.summaryCell}>
            <div className={ui.muted}>{i18n.t('dayEnd.captures.afterClose')}</div>
            <strong data-testid="day-end-after-close">
              {i18n.money(report.captures.afterCloseMinor, c)}
            </strong>
          </div>
          <div className={styles.summaryCell}>
            <div className={ui.muted}>{i18n.t('dayEnd.captures.unallocated')}</div>
            <strong data-testid="day-end-unallocated">
              {i18n.money(report.captures.unallocatedMinor, c)}
            </strong>
          </div>
        </div>
      </section>

      <section className={`${ui.card} ${ui.stack}`}>
        <h2 className={ui.sectionTitle}>{i18n.t('dayEnd.settlementsTitle')}</h2>
        {report.settlements.length === 0 ? (
          <p className={ui.muted}>{i18n.t('dayEnd.settlementsEmpty')}</p>
        ) : (
          <table className={ui.table} data-testid="day-end-settlements">
            <thead>
              <tr>
                <th>{i18n.t('dayEnd.col.source')}</th>
                <th>{i18n.t('dayEnd.col.method')}</th>
                <th>{i18n.t('dayEnd.col.afterClose')}</th>
                <th>{i18n.t('dayEnd.col.count')}</th>
                <th>{i18n.t('dayEnd.col.amount')}</th>
              </tr>
            </thead>
            <tbody>
              {report.settlements.map((row, idx) => (
                <tr
                  key={`${row.source}-${row.method}-${String(row.afterClose)}-${idx}`}
                  data-settlement-row={`${row.source}:${row.method}`}
                  data-after-close={String(row.afterClose)}
                >
                  <td>{sourceLabel(i18n, row.source)}</td>
                  <td>{methodLabel(i18n, row.method)}</td>
                  <td>{row.afterClose ? i18n.t('settings.yes') : i18n.t('settings.no')}</td>
                  <td data-col="count">{i18n.number(row.count)}</td>
                  <td data-col="amount">{i18n.money(row.amountMinor, c)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className={`${ui.card} ${ui.stack}`}>
        <h2 className={ui.sectionTitle}>{i18n.t('dayEnd.refundsTitle')}</h2>
        {report.refunds.length === 0 ? (
          <p className={ui.muted}>{i18n.t('dayEnd.refundsEmpty')}</p>
        ) : (
          <table className={ui.table} data-testid="day-end-refunds">
            <thead>
              <tr>
                <th>{i18n.t('dayEnd.col.source')}</th>
                <th>{i18n.t('dayEnd.col.method')}</th>
                <th>{i18n.t('dayEnd.col.count')}</th>
                <th>{i18n.t('dayEnd.col.amount')}</th>
              </tr>
            </thead>
            <tbody>
              {report.refunds.map((row, idx) => (
                <tr
                  key={`${row.source}-${row.method}-${row.currency}-${idx}`}
                  data-refund-row={`${row.source}:${row.method}`}
                >
                  <td>{sourceLabel(i18n, row.source)}</td>
                  <td>{methodLabel(i18n, row.method)}</td>
                  <td data-col="count">{i18n.number(row.count)}</td>
                  <td data-col="amount">{i18n.money(row.amountMinor, c)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {report.stuckRefunds.length > 0 && (
        <section className={`${ui.card} ${ui.stack}`} data-testid="day-end-stuck-refunds">
          <h2 className={ui.sectionTitle}>{i18n.t('dayEnd.stuckRefundsTitle')}</h2>
          <ul className={styles.itemList}>
            {report.stuckRefunds.map((sr) => (
              <li key={sr.refundId} className={styles.itemTop}>
                <span>{sr.refundId.slice(0, 8)}</span>
                <strong>{i18n.money(sr.amountMinor, c)}</strong>
              </li>
            ))}
          </ul>
        </section>
      )}

      {report.unallocated.length > 0 && (
        <section className={`${ui.card} ${ui.stack}`} data-testid="day-end-unallocated-list">
          <h2 className={ui.sectionTitle}>{i18n.t('dayEnd.unallocatedTitle')}</h2>
          <ul className={styles.itemList}>
            {report.unallocated.map((u) => (
              <li key={u.paymentId} className={styles.itemTop}>
                <span>{u.paymentId.slice(0, 8)}</span>
                <strong>{i18n.money(u.amountMinor, c)}</strong>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
