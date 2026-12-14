'use client';

import { useI18n } from '../../i18n/context';
import { refundStateLabelKey } from '../../lib/payment-helpers';
import type { DayReportBalanceDto, DayReportDto } from '../../lib/payment-types';
import styles from '../operations/Operations.module.css';
import ui from '../ui.module.css';
import { DayEndCapturesTable, DayEndRefundsTable, DayEndSettlementsTable } from './DayEndTables';

function BalanceRows({
  rows,
  testId,
}: {
  readonly rows: readonly DayReportBalanceDto[];
  readonly testId: string;
}) {
  const { i18n } = useI18n();
  if (rows.length === 0) {
    return <strong data-testid={testId}>0</strong>;
  }
  return (
    <div data-testid={testId}>
      {rows.map((row) => (
        <div key={row.currency} data-currency={row.currency}>
          <strong>{i18n.money(row.amountMinor, row.currency)}</strong>
        </div>
      ))}
    </div>
  );
}

export function DayEndSummary({ report }: { readonly report: DayReportDto }) {
  const { i18n } = useI18n();

  return (
    <div className={ui.stack} data-testid="day-end-summary">
      <section className={`${ui.card} ${ui.stack}`}>
        <h2 className={ui.sectionTitle}>{i18n.t('dayEnd.balancesTitle')}</h2>
        <div className={styles.summaryGrid}>
          <div className={styles.summaryCell}>
            <div className={ui.muted}>{i18n.t('dayEnd.openPayable')}</div>
            <BalanceRows rows={report.payable} testId="day-end-open-payable" />
          </div>
          <div className={styles.summaryCell}>
            <div className={ui.muted}>{i18n.t('dayEnd.refundDebt')}</div>
            <BalanceRows rows={report.refundDebt} testId="day-end-refund-debt" />
          </div>
          <div className={styles.summaryCell}>
            <div className={ui.muted}>{i18n.t('dayEnd.pendingPayments')}</div>
            <div data-testid="day-end-pending-payments">
              {report.pendingPayments.length === 0 ? (
                <strong>0</strong>
              ) : (
                report.pendingPayments.map((row) => (
                  <div key={row.currency} data-currency={row.currency}>
                    <strong>
                      {i18n.number(row.count)} · {i18n.money(row.amountMinor, row.currency)}
                    </strong>
                  </div>
                ))
              )}
            </div>
          </div>
          <div className={styles.summaryCell}>
            <div className={ui.muted}>{i18n.t('dayEnd.pendingRefunds')}</div>
            <div data-testid="day-end-pending-refunds">
              {report.pendingRefunds.length === 0 ? (
                <strong>0</strong>
              ) : (
                report.pendingRefunds.map((row) => (
                  <div
                    key={`${row.currency}-${row.state}`}
                    data-currency={row.currency}
                    data-refund-state={row.state}
                  >
                    <strong>
                      {i18n.t(refundStateLabelKey(row.state))} · {i18n.number(row.count)} ·{' '}
                      {i18n.money(row.amountMinor, row.currency)}
                    </strong>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </section>

      <section className={`${ui.card} ${ui.stack}`}>
        <h2 className={ui.sectionTitle}>{i18n.t('dayEnd.capturesTitle')}</h2>
        <DayEndCapturesTable captures={report.captures} />
      </section>

      <section className={`${ui.card} ${ui.stack}`}>
        <h2 className={ui.sectionTitle}>{i18n.t('dayEnd.settlementsTitle')}</h2>
        <DayEndSettlementsTable settlements={report.settlements} />
      </section>

      <section className={`${ui.card} ${ui.stack}`}>
        <h2 className={ui.sectionTitle}>{i18n.t('dayEnd.refundsTitle')}</h2>
        {report.refunds.length === 0 ? (
          <p className={ui.muted}>{i18n.t('dayEnd.refundsEmpty')}</p>
        ) : (
          <DayEndRefundsTable rows={report.refunds} testId="day-end-refunds" />
        )}
      </section>

      {report.failedRefunds.length > 0 && (
        <section className={`${ui.card} ${ui.stack}`}>
          <h2 className={ui.sectionTitle}>{i18n.t('dayEnd.failedRefundsTitle')}</h2>
          <DayEndRefundsTable rows={report.failedRefunds} testId="day-end-failed-refunds" />
        </section>
      )}

      {report.stuckRefunds.length > 0 && (
        <section className={`${ui.card} ${ui.stack}`} data-testid="day-end-stuck-refunds">
          <h2 className={ui.sectionTitle}>{i18n.t('dayEnd.stuckRefundsTitle')}</h2>
          <ul className={styles.itemList}>
            {report.stuckRefunds.map((sr) => (
              <li key={sr.refundId} className={styles.itemTop} data-currency={sr.currency}>
                <span>{sr.refundId.slice(0, 8)}</span>
                <strong>{i18n.money(sr.amountMinor, sr.currency)}</strong>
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
              <li key={u.paymentId} className={styles.itemTop} data-currency={u.currency}>
                <span>{u.paymentId.slice(0, 8)}</span>
                <strong>{i18n.money(u.amountMinor, u.currency)}</strong>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
