'use client';

import { useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import type { CreatedQrLinkDto, QrLinkDto } from '../../lib/types';
import { useIdempotencyKey } from '../../lib/use-idempotency-key';
import ui from '../ui.module.css';
import { QrSheet } from './QrSheet';

export function QrLinksCard({
  pointId,
  sheetLabel,
  guestOrigin,
  links,
  canWrite,
  onLinksChange,
  onError,
}: {
  pointId: string;
  sheetLabel: string;
  guestOrigin: string;
  links: readonly QrLinkDto[];
  canWrite: boolean;
  onLinksChange: (next: QrLinkDto[]) => void;
  onError: (err: unknown) => void;
}) {
  const { i18n } = useI18n();
  const [createdLink, setCreatedLink] = useState<CreatedQrLinkDto | null>(null);
  const [replayedNotice, setReplayedNotice] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const idem = useIdempotencyKey();

  const refreshLinks = async () => {
    const { data } = await apiRequest<{ items: QrLinkDto[] }>(`/points/${pointId}/qr-links`);
    onLinksChange([...data.items]);
  };

  const createLink = async () => {
    if (busy) return;
    setBusy(true);
    onError(undefined);
    setCopied(false);
    setReplayedNotice(false);
    try {
      const target = `/points/${pointId}/qr-links`;
      const { data } = await apiRequest<CreatedQrLinkDto>(target, {
        method: 'POST',
        idempotencyKey: idem.keyFor(target, null),
      });
      idem.succeeded();
      if (data.tokenShown && data.token) {
        setCreatedLink(data);
      } else {
        setCreatedLink(null);
        setReplayedNotice(true);
      }
      await refreshLinks();
    } catch (err) {
      idem.failed(err);
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const revokeLink = async (link: QrLinkDto) => {
    if (busy) return;
    setBusy(true);
    onError(undefined);
    try {
      await apiRequest<QrLinkDto>(`/qr-links/${link.id}/revoke`, {
        method: 'POST',
        ifMatch: link.version,
      });
      if (createdLink?.id === link.id) setCreatedLink(null);
      await refreshLinks();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const rawUrl = createdLink?.token ? `${guestOrigin}/q/${createdLink.token}` : null;

  const copyUrl = async () => {
    if (!rawUrl) return;
    try {
      await navigator.clipboard.writeText(rawUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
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

      {replayedNotice && (
        <p className={`${ui.muted} no-print`} role="status">
          {i18n.t('qr.replayedNoToken')}
        </p>
      )}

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
          <QrSheet label={sheetLabel} url={rawUrl} />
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
                      {link.state === 'ACTIVE' ? i18n.t('status.active') : i18n.t('status.revoked')}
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
  );
}
