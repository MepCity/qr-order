'use client';

import type { StaffRole } from '@qr/domain';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError } from '../../lib/errors';
import type { InvitationDto, MemberDto } from '../../lib/types';
import { ErrorBanner, SuccessBanner } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { InvitationsTable } from './InvitationsTable';
import { InviteForm } from './InviteForm';
import { StaffMembersTable } from './StaffMembersTable';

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

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('staff.title')}</h1>
      <ErrorBanner error={error} />
      <SuccessBanner message={success} />

      <InviteForm
        onCreated={async () => {
          setSuccess(i18n.t('staff.inviteCreated'));
          await load();
        }}
        onError={setError}
      />

      <StaffMembersTable
        members={members}
        selfUserId={me.user.id}
        loading={loading}
        busyId={busyId}
        onChangeRole={changeRole}
        onRevoke={revokeMember}
      />

      <InvitationsTable invitations={invitations} busyId={busyId} onRevoke={revokeInvitation} />
    </div>
  );
}
