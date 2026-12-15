'use client';

import { localize } from '@qr/domain';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { fetchAllPages } from '../../lib/pagination';
import type { AreaDto, BranchDto, PointDto, QrLinkDto } from '../../lib/types';
import { ErrorBanner, SuccessBanner, TruncatedNotice } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { PointForm } from './PointForm';
import { QrLinksCard } from './QrLinksCard';

export function PointDetailView({
  pointId,
  guestOrigin,
}: {
  pointId: string;
  guestOrigin: string;
}) {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canWrite = hasPermission('structure.write');

  const [point, setPoint] = useState<PointDto | null>(null);
  const [branch, setBranch] = useState<BranchDto | null>(null);
  const [areas, setAreas] = useState<AreaDto[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [links, setLinks] = useState<QrLinkDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const { data: pt } = await apiRequest<PointDto>(`/points/${pointId}`);
      const [br, ar, qr] = await Promise.all([
        apiRequest<BranchDto>(`/branches/${pt.branchId}`),
        fetchAllPages<AreaDto>('/areas', { branchId: pt.branchId, archived: 'include' }),
        apiRequest<{ items: QrLinkDto[] }>(`/points/${pointId}/qr-links`),
      ]);
      setPoint(pt);
      setBranch(br.data);
      setAreas(ar.items);
      setTruncated(ar.truncated);
      setLinks([...qr.data.items]);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [pointId]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleArchive = async () => {
    if (busy || !point) return;
    setBusy(true);
    setError(undefined);
    setSuccess(null);
    try {
      const { data } = await apiRequest<PointDto>(
        `/points/${point.id}/${point.archivedAt ? 'restore' : 'archive'}`,
        { method: 'POST', ifMatch: point.version },
      );
      setPoint(data);
      setSuccess(i18n.t('app.saved'));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className={ui.stack}>
        <h1 className={ui.pageTitle}>{i18n.t('structure.points')}</h1>
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      </div>
    );
  }
  if (!point || !branch) {
    return (
      <div className={ui.stack}>
        <h1 className={ui.pageTitle}>{i18n.t('structure.points')}</h1>
        <ErrorBanner error={error} />
        <Link href="/yapi">{i18n.t('action.back')}</Link>
      </div>
    );
  }

  const displayLabel = localize(point.label, i18n.ui, branch.defaultLocale);

  return (
    <div className={ui.stack}>
      <div className="no-print">
        <Link href="/yapi">{i18n.t('action.back')}</Link>
      </div>
      <div className={`${ui.row} no-print`}>
        <h1 className={ui.pageTitleData}>{displayLabel}</h1>
        <span className={ui.badge}>{i18n.t(`structure.kind.${point.kind}`)}</span>
        {point.archivedAt && <span className={ui.badge}>{i18n.t('status.archived')}</span>}
        {canWrite && (
          <button
            type="button"
            className={`${ui.button} ${ui.smallBtn}`}
            disabled={busy}
            onClick={() => void toggleArchive()}
            data-testid="point-archive-btn"
          >
            {point.archivedAt ? i18n.t('action.restore') : i18n.t('action.archive')}
          </button>
        )}
      </div>

      <div className="no-print">
        <ErrorBanner error={error} />
        <TruncatedNotice truncated={truncated} />
        <SuccessBanner message={success} />
      </div>

      {canWrite && (
        <div className="no-print">
          <PointForm
            branch={branch}
            areas={areas}
            point={point}
            onDone={(saved) => {
              setPoint(saved);
              setSuccess(i18n.t('app.saved'));
            }}
          />
        </div>
      )}

      <QrLinksCard
        pointId={pointId}
        sheetLabel={`${branch.name} · ${displayLabel}`}
        guestOrigin={guestOrigin}
        links={links}
        canWrite={canWrite}
        onLinksChange={setLinks}
        onError={setError}
      />
    </div>
  );
}
