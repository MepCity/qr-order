'use client';

import Link from 'next/link';
import { useI18n } from '../i18n/context';
import { useSession } from './PanelShell';
import ui from './ui.module.css';

export function OverviewView() {
  const { i18n } = useI18n();
  const { me, hasPermission } = useSession();

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('overview.title')}</h1>
      <section className={ui.card}>
        <p>{i18n.t('overview.welcome', { name: me.user.displayName })}</p>
        {me.tenant && me.role && (
          <p className={ui.muted}>
            {i18n.t('overview.currentTenant', {
              tenant: me.tenant.name,
              role: i18n.t(`role.${me.role}`),
            })}
          </p>
        )}
        <div className={ui.inlineActions}>
          {hasPermission('orders.read') && (
            <Link href="/operasyon" className={`${ui.button} ${ui.primary}`}>
              {i18n.t('nav.operations')}
            </Link>
          )}
          <Link href="/yapi" className={ui.button}>
            {i18n.t('nav.structure')}
          </Link>
          <Link href="/menu" className={ui.button}>
            {i18n.t('nav.menu')}
          </Link>
          <Link href="/ayarlar" className={ui.button}>
            {i18n.t('nav.settings')}
          </Link>
          {hasPermission('staff.manage') && (
            <Link href="/personel" className={ui.button}>
              {i18n.t('nav.staff')}
            </Link>
          )}
          <Link href="/hesap" className={ui.button}>
            {i18n.t('nav.account')}
          </Link>
        </div>
      </section>
    </div>
  );
}
