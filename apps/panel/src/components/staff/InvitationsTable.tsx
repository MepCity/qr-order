'use client';

import { useI18n } from '../../i18n/context';
import type { InvitationDto } from '../../lib/types';
import ui from '../ui.module.css';

export function InvitationsTable({
  invitations,
  busyId,
  onRevoke,
}: {
  invitations: readonly InvitationDto[];
  busyId: string | null;
  onRevoke: (id: string) => Promise<void>;
}) {
  const { i18n } = useI18n();

  return (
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
                        onClick={() => void onRevoke(inv.id)}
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
  );
}
