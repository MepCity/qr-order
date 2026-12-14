'use client';

import { localize } from '@qr/domain';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import type {
  AreaDto,
  BranchDto,
  CreatedQrLinkDto,
  PageDto,
  PointDto,
  QrLinkDto,
} from '../../lib/types';
import { ErrorBanner, SuccessBanner } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { PointForm } from './AreaPointForms';
import { QrSheet } from './QrSheet';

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
  const [links, setLinks] = useState<QrLinkDto[]>([]);
  const [createdLink, setCreatedLink] = useState<CreatedQrLinkDto | null>(null);
  const [copied, setCopied] = useState(false);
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
        apiRequest<PageDto<AreaDto>>(`/areas?branchId=${pt.branchId}&archived=include&limit=100`),
        apiRequest<{ items: QrLinkDto[] }>(`/points/${pointId}/qr-links`),
      ]);
      setPoint(pt);
      setBranch(br.data);
      setAreas([...ar.data.items]);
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

  const createLink = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setCopied(false);
    try {
      const { data } = await apiRequest<CreatedQrLinkDto>(`/points/${pointId}/qr-links`, {
        method: 'POST',
      });
      setCreatedLink(data);
      const { data: refreshed } = await apiRequest<{ items: QrLinkDto[] }>(
        `/points/${pointId}/qr-links`,
      );
      setLinks([...refreshed.items]);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const revokeLink = async (link: QrLinkDto) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await apiRequest<QrLinkDto>(`/qr-links/${link.id}/revoke`, {
        method: 'POST',
        ifMatch: link.version,
      });
      if (createdLink?.id === link.id) setCreatedLink(null);
      const { data: refreshed } = await apiRequest<{ items: QrLinkDto[] }>(
        `/points/${pointId}/qr-links`,
      );
      setLinks([...refreshed.items]);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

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

  const rawUrl = createdLink ? `${guestOrigin}/q/${createdLink.token}` : null;

  const copyUrl = async () => {
    if (!rawUrl) return;
    try {
      await navigator.clipboard.writeText(rawUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  if (loading) return <p className={ui.muted}>{i18n.t('app.loading')}</p>;
  if (!point || !branch) {
    return (
      <div className={ui.stack}>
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
        <h1 className={ui.pageTitle}>{displayLabel}</h1>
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

      <section className={ui.card}>
        <div className={`${ui.row} no-print`}>
          <h2 className={ui.sectionTitle}>{i18n.t('qr.title')}</h2>
          {canWrite && (
            <button
              type="button"
              className={`${ui.button} ${ui.primary}`}
              disabled={busy}
              onClick={() => void createLink()}
              data-testid="create-qr-btn"
            >
              {i18n.t('qr.create')}
            </button>
          )}
        </div>

        {createdLink && rawUrl && (
          <div className={ui.card} data-testid="created-qr-box">
            <div className="no-print">
              <strong>{i18n.t('qr.createdOnceTitle')}</strong>
              <p className={ui.muted}>{i18n.t('qr.createdOnceHint')}</p>
              <div className={ui.inlineActions}>
                <input
                  type="text"
                  readOnly
                  aria-label={i18n.t('qr.linkLabel')}
                  className={ui.input}
                  value={rawUrl}
                  data-testid="created-qr-url"
                />
                <button type="button" className={ui.button} onClick={() => void copyUrl()}>
                  {copied ? i18n.t('action.copied') : i18n.t('action.copy')}
                </button>
                <button type="button" className={ui.button} onClick={() => window.print()}>
                  {i18n.t('action.print')}
                </button>
              </div>
            </div>
            <QrSheet label={`${branch.name} · ${displayLabel}`} url={rawUrl} />
          </div>
        )}

        <div className={`${ui.tableWrap} no-print`}>
          {links.length === 0 ? (
            <p className={ui.muted}>{i18n.t('app.empty')}</p>
          ) : (
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>{i18n.t('qr.state')}</th>
                  <th>{i18n.t('qr.createdAt')}</th>
                  <th>{i18n.t('qr.revokedAt')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {links.map((link) => (
                  <tr key={link.id} data-testid={`qr-link-${link.id}`}>
                    <td>
                      <span className={`${ui.badge} ${link.state === 'ACTIVE' ? ui.badgeOk : ''}`}>
                        {link.state === 'ACTIVE'
                          ? i18n.t('status.active')
                          : i18n.t('status.revoked')}
                      </span>
                    </td>
                    <td>{i18n.dateTime(link.createdAt)}</td>
                    <td>{link.revokedAt ? i18n.dateTime(link.revokedAt) : '—'}</td>
                    <td>
                      {canWrite && link.state === 'ACTIVE' && (
                        <button
                          type="button"
                          className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
                          disabled={busy}
                          onClick={() => void revokeLink(link)}
                          data-testid={`revoke-qr-${link.id}`}
                        >
                          {i18n.t('action.revoke')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
