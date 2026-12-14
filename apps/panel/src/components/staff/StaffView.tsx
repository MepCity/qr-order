'use client';

import { STAFF_ROLES, type StaffRole } from '@qr/domain';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import type { InvitationDto, MemberDto } from '../../lib/types';
import { ErrorBanner, FieldError, SuccessBanner } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';

export function StaffView() {
  const { i18n } = useI18n();
  const { me, hasPermission } = useSession();
  const canManage = hasPermission('staff.manage');

  const [members, setMembers] = useState<MemberDto[]>([]);
  const [invitations, setInvitations] = useState<InvitationDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<StaffRole>('STAFF');
  const [inviting, setInviting] = useState(false);

  const load = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(undefined);
    try {
      const [m, inv] = await Promise.all([
        apiRequest<{ items: MemberDto[] }>('/staff'),
        apiRequest<{ items: InvitationDto[] }>('/invitations'),
      ]);
      setMembers([...m.data.items]);
      setInvitations([...inv.data.items]);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [canManage]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!canManage) {
    return (
      <div className={ui.stack}>
        <h1 className={ui.pageTitle}>{i18n.t('staff.title')}</h1>
        <ErrorBanner message={i18n.t('staff.ownerOnly')} />
      </div>
    );
  }

  const changeRole = async (member: MemberDto, nextRole: StaffRole) => {
    if (busyId || member.role === nextRole) return;
    setBusyId(member.userId);
    setError(undefined);
    setSuccess(null);
    try {
      await apiRequest<MemberDto>(`/staff/${member.userId}`, {
        method: 'PATCH',
        ifMatch: member.version,
        body: { role: nextRole },
      });
      setSuccess(i18n.t('app.saved'));
      await load();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) await load();
      setError(err);
    } finally {
      setBusyId(null);
    }
  };

  const revokeMember = async (member: MemberDto) => {
    if (busyId) return;
    setBusyId(member.userId);
    setError(undefined);
    setSuccess(null);
    try {
      await apiRequest<void>(`/staff/${member.userId}/revoke`, {
        method: 'POST',
        ifMatch: member.version,
      });
      setSuccess(i18n.t('app.saved'));
      await load();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) await load();
      setError(err);
    } finally {
      setBusyId(null);
    }
  };

  const sendInvite = async (e: FormEvent) => {
    e.preventDefault();
    if (inviting) return;
    setInviting(true);
    setError(undefined);
    setSuccess(null);
    try {
      await apiRequest<InvitationDto>('/invitations', {
        method: 'POST',
        body: { email: inviteEmail, role: inviteRole },
      });
      setInviteEmail('');
      setSuccess(i18n.t('staff.inviteCreated'));
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setInviting(false);
    }
  };

  const revokeInvitation = async (id: string) => {
    if (busyId) return;
    setBusyId(id);
    setError(undefined);
    setSuccess(null);
    try {
      await apiRequest<void>(`/invitations/${id}/revoke`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusyId(null);
    }
  };

  const fields = fieldErrorsOf(error);

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('staff.title')}</h1>
      <ErrorBanner error={error} />
      <SuccessBanner message={success} />

      <section className={`${ui.card} ${ui.stack}`}>
        <h2 className={ui.sectionTitle}>{i18n.t('staff.inviteTitle')}</h2>
        <form onSubmit={(e) => void sendInvite(e)} className={ui.row} noValidate>
          <div className={ui.field}>
            <label htmlFor="invite-email">{i18n.t('auth.email')}</label>
            <input
              id="invite-email"
              type="email"
              required
              className={ui.input}
              value={inviteEmail}
              disabled={inviting}
              onChange={(e) => setInviteEmail(e.target.value)}
            />
            <FieldError message={fields.email} />
          </div>
          <div className={ui.field}>
            <label htmlFor="invite-role">{i18n.t('staff.role')}</label>
            <select
              id="invite-role"
              className={ui.select}
              value={inviteRole}
              disabled={inviting}
              onChange={(e) => setInviteRole(e.target.value as StaffRole)}
            >
              {STAFF_ROLES.map((r) => (
                <option key={r} value={r}>
                  {i18n.t(`role.${r}`)}
                </option>
              ))}
            </select>
            <FieldError message={fields.role} />
          </div>
          <button
            type="submit"
            className={`${ui.button} ${ui.primary}`}
            disabled={inviting}
            data-testid="invite-submit-btn"
          >
            {inviting ? i18n.t('action.saving') : i18n.t('staff.inviteSubmit')}
          </button>
        </form>
      </section>

      <section className={`${ui.card} ${ui.stack}`}>
        <h2 className={ui.sectionTitle}>{i18n.t('staff.members')}</h2>
        {loading ? (
          <p className={ui.muted}>{i18n.t('app.loading')}</p>
        ) : members.length === 0 ? (
          <p className={ui.muted}>{i18n.t('app.empty')}</p>
        ) : (
          <div className={ui.tableWrap}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>{i18n.t('auth.displayName')}</th>
                  <th>{i18n.t('staff.role')}</th>
                  <th>{i18n.t('staff.lastSeenAt')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {members.map((member) => {
                  const isSelf = member.userId === me.user.id;
                  return (
                    <tr key={member.userId} data-testid={`member-row-${member.email}`}>
                      <td>
                        <strong>{member.displayName}</strong>{' '}
                        {isSelf && <span className={ui.badge}>{i18n.t('staff.selfLabel')}</span>}
                        {member.state === 'DISABLED' && (
                          <span className={`${ui.badge} ${ui.badgeWarn}`}>
                            {i18n.t('status.disabled')}
                          </span>
                        )}
                        <div className={ui.muted}>{member.email}</div>
                      </td>
                      <td>
                        <select
                          aria-label={`${i18n.t('staff.role')} · ${member.email}`}
                          className={ui.select}
                          value={member.role}
                          disabled={isSelf || busyId === member.userId}
                          onChange={(e) => void changeRole(member, e.target.value as StaffRole)}
                        >
                          {STAFF_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {i18n.t(`role.${r}`)}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        {member.lastSeenAt
                          ? i18n.dateTime(member.lastSeenAt)
                          : i18n.t('staff.neverSeen')}
                      </td>
                      <td>
                        <button
                          type="button"
                          className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
                          disabled={isSelf || busyId === member.userId}
                          onClick={() => void revokeMember(member)}
                        >
                          {i18n.t('action.revoke')}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={`${ui.card} ${ui.stack}`}>
        <h2 className={ui.sectionTitle}>{i18n.t('staff.invitations')}</h2>
        {invitations.length === 0 ? (
          <p className={ui.muted}>{i18n.t('app.empty')}</p>
        ) : (
          <div className={ui.tableWrap}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>{i18n.t('auth.email')}</th>
                  <th>{i18n.t('staff.role')}</th>
                  <th>{i18n.t('qr.state')}</th>
                  <th>{i18n.t('account.sessionExpires')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {invitations.map((inv) => (
                  <tr key={inv.id} data-testid={`invitation-row-${inv.email}`}>
                    <td>{inv.email}</td>
                    <td>{i18n.t(`role.${inv.role}`)}</td>
                    <td>
                      <span className={ui.badge}>{i18n.t(`staff.invState.${inv.state}`)}</span>
                    </td>
                    <td>{i18n.dateTime(inv.expiresAt)}</td>
                    <td>
                      {inv.state === 'PENDING' && (
                        <button
                          type="button"
                          className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
                          disabled={busyId === inv.id}
                          onClick={() => void revokeInvitation(inv.id)}
                        >
                          {i18n.t('action.revoke')}
                        </button>
                      )}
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
