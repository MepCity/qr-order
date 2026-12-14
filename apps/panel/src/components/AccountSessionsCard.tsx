'use client';

import { useState } from 'react';
import { useI18n } from '../i18n/context';
import { apiRequest } from '../lib/client';
import type { StaffSession } from '../lib/types';
import { ErrorBanner, SuccessBanner } from './Feedback';
import { ConfirmDialog } from './ListPrimitives';
import ui from './ui.module.css';

export function AccountSessionsCard({
  sessions,
  loading,
  error,
  onReload,
}: {
  sessions: readonly StaffSession[];
  loading: boolean;
  error: unknown;
  onReload: () => Promise<void>;
}) {
  const { i18n } = useI18n();
  const [pending, setPending] = useState(false);
  const [confirmOthers, setConfirmOthers] = useState(false);
  const [actionError, setActionError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);

  const revokeOne = async (id: string) => {
    if (pending) return;
    setPending(true);
    setActionError(undefined);
    setSuccess(null);
    try {
      await apiRequest<void>(`/auth/sessions/${id}`, { method: 'DELETE' });
      await onReload();
    } catch (err) {
      setActionError(err);
    } finally {
      setPending(false);
    }
  };

  const revokeOthers = async () => {
    if (pending) return;
    setPending(true);
    setActionError(undefined);
    setSuccess(null);
    try {
      const { data } = await apiRequest<{ revoked: number }>('/auth/sessions', {
        method: 'DELETE',
      });
      setConfirmOthers(false);
      setSuccess(i18n.t('account.revokedOthers', { count: data.revoked }));
      await onReload();
    } catch (err) {
      setActionError(err);
    } finally {
      setPending(false);
    }
  };

  const hasOthers = sessions.some((s) => !s.current);

  return (
    <section className={ui.card}>
      <div className={ui.row}>
        <h2 className={ui.sectionTitle}>{i18n.t('account.sessionsTitle')}</h2>
        <button
          type="button"
          className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
          disabled={pending || !hasOthers}
          onClick={() => setConfirmOthers(true)}
        >
          {i18n.t('account.revokeOthers')}
        </button>
      </div>
      <ErrorBanner error={actionError ?? error} />
      <SuccessBanner message={success} />
      {confirmOthers && (
        <ConfirmDialog
          title={i18n.t('account.confirmRevokeOthersTitle')}
          body={i18n.t('account.confirmRevokeOthersBody')}
          confirmLabel={i18n.t('action.revoke')}
          pending={pending}
          onConfirm={() => void revokeOthers()}
          onCancel={() => setConfirmOthers(false)}
        />
      )}
      {loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : sessions.length === 0 ? (
        <p className={ui.muted}>{i18n.t('app.empty')}</p>
      ) : (
        <div className={ui.tableWrap}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>{i18n.t('account.sessionCreated')}</th>
                <th>{i18n.t('account.sessionLastSeen')}</th>
                <th>{i18n.t('account.sessionExpires')}</th>
                <th>{i18n.t('qr.state')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sessions.map((session) => (
                <tr key={session.id}>
                  <td>{i18n.dateTime(session.createdAt)}</td>
                  <td>{i18n.dateTime(session.lastSeenAt)}</td>
                  <td>{i18n.dateTime(session.expiresAt)}</td>
                  <td>
                    {session.current ? (
                      <span className={`${ui.badge} ${ui.badgeOk}`}>
                        {i18n.t('account.currentSession')}
                      </span>
                    ) : (
                      <span className={ui.badge}>{i18n.t('status.active')}</span>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
                      disabled={pending}
                      onClick={() => void revokeOne(session.id)}
                    >
                      {i18n.t('action.revoke')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
