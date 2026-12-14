'use client';

import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../i18n/context';
import { apiRequest } from '../lib/client';
import type { StaffSession } from '../lib/types';
import { AccountSessionsCard } from './AccountSessionsCard';
import { ChangePasswordCard } from './ChangePasswordCard';
import { useSession } from './PanelShell';
import ui from './ui.module.css';

export function AccountView() {
  const { i18n } = useI18n();
  const { me, switchTenant } = useSession();
  const [sessions, setSessions] = useState<StaffSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [sessionsError, setSessionsError] = useState<unknown>(undefined);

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

      <ChangePasswordCard onChanged={loadSessions} />

      <AccountSessionsCard
        sessions={sessions}
        loading={loadingSessions}
        error={sessionsError}
        onReload={loadSessions}
      />
    </div>
  );
}
