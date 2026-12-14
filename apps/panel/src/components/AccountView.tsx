'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useI18n } from '../i18n/context';
import { apiRequest } from '../lib/client';
import { fieldErrorsOf } from '../lib/errors';
import type { StaffSession } from '../lib/types';
import { ErrorBanner, FieldError, SuccessBanner } from './Feedback';
import { useSession } from './PanelShell';
import ui from './ui.module.css';

export function AccountView() {
  const { i18n } = useI18n();
  const { me, switchTenant } = useSession();
  const [sessions, setSessions] = useState<StaffSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [sessionsError, setSessionsError] = useState<unknown>(undefined);
  const [sessionsSuccess, setSessionsSuccess] = useState<string | null>(null);
  const [pendingSession, setPendingSession] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const [pendingPass, setPendingPass] = useState(false);
  const [passError, setPassError] = useState<unknown>(undefined);
  const [passSuccess, setPassSuccess] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    setSessionsError(undefined);
    try {
      const { data } = await apiRequest<StaffSession[]>('/auth/sessions');
      setSessions(data);
    } catch (err) {
      setSessionsError(err);
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const revokeOne = async (id: string) => {
    if (pendingSession) return;
    setPendingSession(true);
    setSessionsError(undefined);
    setSessionsSuccess(null);
    try {
      await apiRequest<void>(`/auth/sessions/${id}`, { method: 'DELETE' });
      await loadSessions();
    } catch (err) {
      setSessionsError(err);
    } finally {
      setPendingSession(false);
    }
  };

  const revokeOthers = async () => {
    if (pendingSession) return;
    setPendingSession(true);
    setSessionsError(undefined);
    setSessionsSuccess(null);
    try {
      const { data } = await apiRequest<{ revoked: number }>('/auth/sessions', {
        method: 'DELETE',
      });
      setSessionsSuccess(i18n.t('account.revokedOthers', { count: data.revoked }));
      await loadSessions();
    } catch (err) {
      setSessionsError(err);
    } finally {
      setPendingSession(false);
    }
  };

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (pendingPass) return;
    if (newPassword !== confirmPassword) {
      setMismatch(true);
      return;
    }
    setMismatch(false);
    setPendingPass(true);
    setPassError(undefined);
    setPassSuccess(null);
    try {
      await apiRequest<void>('/auth/password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPassSuccess(i18n.t('account.passwordChanged'));
      await loadSessions();
    } catch (err) {
      setPassError(err);
    } finally {
      setPendingPass(false);
    }
  };

  const passFields = fieldErrorsOf(passError);

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('account.title')}</h1>

      <section className={ui.card}>
        <h2 className={ui.sectionTitle}>{i18n.t('account.tenantsTitle')}</h2>
        <div className={ui.stack}>
          {me.memberships.map((m) => {
            const active = me.tenant?.id === m.tenantId;
            return (
              <div key={m.tenantId} className={ui.inlineActions}>
                <strong>{m.name}</strong>
                <span className={ui.badge}>{i18n.t(`role.${m.role}`)}</span>
                {active ? (
                  <span className={`${ui.badge} ${ui.badgeOk}`}>
                    {i18n.t('account.activeTenant')}
                  </span>
                ) : (
                  <button
                    type="button"
                    className={`${ui.button} ${ui.smallBtn}`}
                    onClick={() => void switchTenant(m.tenantId)}
                  >
                    {i18n.t('action.select')}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className={ui.card}>
        <h2 className={ui.sectionTitle}>{i18n.t('account.changePasswordTitle')}</h2>
        <ErrorBanner error={passError} />
        <SuccessBanner message={passSuccess} />
        <form onSubmit={(e) => void changePassword(e)} className={ui.stack} noValidate>
          <p className={ui.muted}>{i18n.t('auth.passwordHint')}</p>
          <div className={ui.row}>
            <div className={ui.field}>
              <label htmlFor="acc-current-pass">{i18n.t('account.currentPassword')}</label>
              <input
                id="acc-current-pass"
                type="password"
                autoComplete="current-password"
                required
                className={ui.input}
                value={currentPassword}
                disabled={pendingPass}
                onChange={(e) => setCurrentPassword(e.target.value)}
              />
              <FieldError message={passFields.currentPassword} />
            </div>
            <div className={ui.field}>
              <label htmlFor="acc-new-pass">{i18n.t('auth.newPassword')}</label>
              <input
                id="acc-new-pass"
                type="password"
                autoComplete="new-password"
                required
                className={ui.input}
                value={newPassword}
                disabled={pendingPass}
                onChange={(e) => setNewPassword(e.target.value)}
              />
              <FieldError message={passFields.newPassword} />
            </div>
            <div className={ui.field}>
              <label htmlFor="acc-confirm-pass">{i18n.t('auth.confirmPassword')}</label>
              <input
                id="acc-confirm-pass"
                type="password"
                autoComplete="new-password"
                required
                className={ui.input}
                value={confirmPassword}
                disabled={pendingPass}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
              <FieldError message={mismatch ? i18n.t('auth.passwordMismatch') : undefined} />
            </div>
          </div>
          <div>
            <button type="submit" className={`${ui.button} ${ui.primary}`} disabled={pendingPass}>
              {pendingPass ? i18n.t('action.saving') : i18n.t('action.save')}
            </button>
          </div>
        </form>
      </section>

      <section className={ui.card}>
        <div className={ui.row}>
          <h2 className={ui.sectionTitle}>{i18n.t('account.sessionsTitle')}</h2>
          <button
            type="button"
            className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
            disabled={pendingSession || sessions.filter((s) => !s.current).length === 0}
            onClick={() => void revokeOthers()}
          >
            {i18n.t('account.revokeOthers')}
          </button>
        </div>
        <ErrorBanner error={sessionsError} />
        <SuccessBanner message={sessionsSuccess} />
        {loadingSessions ? (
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
                        disabled={pendingSession}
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
    </div>
  );
}
