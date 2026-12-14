'use client';

import { STAFF_ROLES, type StaffRole } from '@qr/domain';
import { useState } from 'react';
import { useI18n } from '../../i18n/context';
import type { MemberDto } from '../../lib/types';
import { ConfirmDialog } from '../ListPrimitives';
import ui from '../ui.module.css';

export function StaffMembersTable({
  members,
  selfUserId,
  loading,
  busyId,
  onChangeRole,
  onRevoke,
}: {
  members: readonly MemberDto[];
  selfUserId: string;
  loading: boolean;
  busyId: string | null;
  onChangeRole: (member: MemberDto, nextRole: StaffRole) => Promise<void>;
  onRevoke: (member: MemberDto) => Promise<void>;
}) {
  const { i18n } = useI18n();
  const [pendingRevoke, setPendingRevoke] = useState<MemberDto | null>(null);

  return (
    <section className={`${ui.card} ${ui.stack}`}>
      <h2 className={ui.sectionTitle}>{i18n.t('staff.members')}</h2>
      {pendingRevoke && (
        <ConfirmDialog
          title={i18n.t('staff.confirmRevokeTitle')}
          body={i18n.t('staff.confirmRevokeBody', { email: pendingRevoke.email })}
          confirmLabel={i18n.t('action.revoke')}
          pending={busyId === pendingRevoke.userId}
          onConfirm={() => {
            const target = pendingRevoke;
            setPendingRevoke(null);
            void onRevoke(target);
          }}
          onCancel={() => setPendingRevoke(null)}
        />
      )}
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
              {(() => {
                const activeOwners = members.filter(
                  (m) => m.role === 'OWNER' && m.state === 'ACTIVE',
                ).length;
                return members.map((member) => {
                  const isSelf = member.userId === selfUserId;
                  const isSoleOwner = isSelf && member.role === 'OWNER' && activeOwners === 1;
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
                        {isSoleOwner && (
                          <div className={ui.muted} data-testid="last-owner-note">
                            {i18n.t('error.LAST_OWNER')}
                          </div>
                        )}
                      </td>
                      <td>
                        <select
                          aria-label={`${i18n.t('staff.role')} · ${member.email}`}
                          className={ui.select}
                          value={member.role}
                          disabled={isSelf || busyId === member.userId}
                          onChange={(e) => void onChangeRole(member, e.target.value as StaffRole)}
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
                          onClick={() => setPendingRevoke(member)}
                          data-testid={`revoke-member-${member.email}`}
                        >
                          {i18n.t('action.revoke')}
                        </button>
                      </td>
                    </tr>
                  );
                });
              })()}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
