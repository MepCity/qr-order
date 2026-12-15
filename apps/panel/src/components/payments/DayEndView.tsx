'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { downloadCsv } from '../../lib/csv-download';
import { buildDayReportCsvUrl } from '../../lib/payment-helpers';
import type { DayReportDto } from '../../lib/payment-types';
import { RequestGate } from '../../lib/request-gate';
import { ErrorBanner, TruncatedNotice } from '../Feedback';
import { useBranchSelection } from '../operations/use-branch-selection';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { DayEndSummary } from './DayEndSummary';
import { FindingsSection, type FindingsScope } from './FindingsSection';

const ACCOUNT_SCOPE: FindingsScope = { kind: 'account' };

export function DayEndView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canRead = hasPermission('payments.read');
  const canResolve = hasPermission('payments.refund');
  const sel = useBranchSelection(false);
  // null: the branch's current business day, as the report answer names it (G-5).
  const [day, setDay] = useState<string | null>(null);
  const [report, setReport] = useState<DayReportDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [csvError, setCsvError] = useState<unknown>(undefined);
  const [csvMessage, setCsvMessage] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const gateRef = useRef(new RequestGate());

  useEffect(() => setDay(null), [sel.branchId]);

  const fetchReport = useCallback(
    async (branchId: string, targetDay: string | null, preserve: boolean) => {
      const gate = gateRef.current;
      gate.reset();
      const ticket = gate.start();
      if (!preserve) {
        setLoading(true);
        setReport(null);
      }
      setError(undefined);
      const qs = targetDay ? `?${new URLSearchParams({ day: targetDay }).toString()}` : '';
      const res = await gate.run(ticket, (signal) =>
        apiRequest<DayReportDto>(`/branches/${encodeURIComponent(branchId)}/day-report${qs}`, {
          signal,
        }),
      );
      if (res.status === 'stale') return;
      if (res.status === 'ok') setReport(res.value.data);
      else setError(res.error);
      if (!preserve) setLoading(false);
    },
    [],
  );

  const loadReport = useCallback(async () => {
    if (!canRead || !sel.branchId) {
      gateRef.current.reset();
      setReport(null);
      return;
    }
    await fetchReport(sel.branchId, day, false);
  }, [canRead, sel.branchId, day, fetchReport]);

  const refreshShownReport = useCallback(async () => {
    if (!canRead || !report) return;
    await fetchReport(report.branchId, report.businessDay, true);
  }, [canRead, report, fetchReport]);

  useEffect(() => {
    void loadReport();
    const gate = gateRef.current;
    return () => gate.reset();
  }, [loadReport]);

  const downloadReport = async (shown: DayReportDto) => {
    setDownloading(true);
    setCsvError(undefined);
    setCsvMessage(null);
    const result = await downloadCsv(
      buildDayReportCsvUrl(shown.branchId, shown.businessDay, i18n.ui),
      `day-report-${shown.businessDay}.csv`,
    );
    setDownloading(false);
    if (result.ok) return;
    if (result.notCsv) setCsvMessage(i18n.t('dayEnd.csvInvalid'));
    else setCsvError(result.error);
  };

  if (!canRead) {
    return (
      <div className={ui.card} data-testid="day-end-no-permission">
        <h1 className={ui.pageTitle}>{i18n.t('dayEnd.title')}</h1>
        <p className={ui.muted}>{i18n.t('dayEnd.noPermission')}</p>
      </div>
    );
  }

  return (
    <div className={ui.stack} data-testid="day-end-page">
      <div className={ui.pageHeader}>
        <h1 className={ui.pageTitle}>{i18n.t('dayEnd.title')}</h1>
        <div className={ui.inlineActions}>
          {sel.branches.length > 0 && (
            <select
              aria-label={i18n.t('payments.branch')}
              className={ui.select}
              value={sel.branchId ?? ''}
              onChange={(e) => sel.selectBranch(e.target.value)}
              data-testid="day-end-branch-select"
            >
              {sel.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          )}
          <input
            type="date"
            aria-label={i18n.t('payments.day')}
            className={ui.input}
            value={day ?? report?.businessDay ?? ''}
            onChange={(e) => setDay(e.target.value || null)}
            data-testid="day-end-day-input"
          />
          {day !== null && (
            <button
              type="button"
              className={ui.button}
              onClick={() => setDay(null)}
              data-testid="day-end-today-btn"
            >
              {i18n.t('payments.today')}
            </button>
          )}
          {report && (
            <button
              type="button"
              className={`${ui.button} ${ui.primary}`}
              disabled={downloading}
              onClick={() => void downloadReport(report)}
              data-testid="day-end-csv-btn"
              data-csv-day={report.businessDay}
            >
              {downloading ? i18n.t('dayEnd.csvDownloading') : i18n.t('dayEnd.csvDownload')}
            </button>
          )}
        </div>
      </div>

      <TruncatedNotice truncated={sel.truncated} />
      <ErrorBanner error={csvError ?? error ?? sel.error} message={csvMessage} />
      {error !== undefined && (
        <div>
          <button type="button" className={ui.button} onClick={() => void loadReport()}>
            {i18n.t('action.reload')}
          </button>
        </div>
      )}

      {sel.loadingBranches || loading ? (
        <p className={ui.muted}>{i18n.t('dayEnd.loading')}</p>
      ) : report ? (
        <DayEndSummary report={report} />
      ) : null}

      {report && (
        <FindingsSection
          key={`${report.branchId}:${report.businessDay}`}
          scope={{ kind: 'branch', branchId: report.branchId, day: report.businessDay }}
          canResolve={canResolve}
          onResolved={refreshShownReport}
        />
      )}

      {/* The account's own findings (no branch): the same for every branch and day (Y-1). */}
      <FindingsSection
        scope={ACCOUNT_SCOPE}
        canResolve={canResolve}
        onResolved={refreshShownReport}
      />
    </div>
  );
}
