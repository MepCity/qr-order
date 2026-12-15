'use client';

import { useI18n } from '../i18n/context';
import type { Me } from '../lib/types';
import ui from './ui.module.css';

export function TenantPickerCard({
  memberships,
  busy,
  onSelect,
}: {
  memberships: Me['memberships'];
  busy: boolean;
  onSelect: (tenantId: string) => void;
}) {
  const { i18n } = useI18n();
  return (
    <section className={ui.card} data-testid="tenant-picker">
      <h1 className={ui.pageTitle}>{i18n.t('overview.selectTenantTitle')}</h1>
      <p className={ui.muted}>{i18n.t('overview.selectTenantBody')}</p>
      <div className={ui.stack}>
        {memberships.map((m) => (
          <div key={m.tenantId} className={ui.inlineActions}>
            <button
              type="button"
              className={`${ui.button} ${ui.primary} ${ui.buttonData}`}
              disabled={busy}
              onClick={() => onSelect(m.tenantId)}
            >
              {m.name} ({i18n.t(`role.${m.role}`)})
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
