'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useI18n } from '../../i18n/context';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';

export function StructureTabs() {
  const pathname = usePathname();
  const { i18n } = useI18n();
  const { hasPermission } = useSession();

  const tabs = [{ href: '/yapi', label: i18n.t('structure.tab.tree'), exact: true }];
  if (hasPermission('orders.read')) {
    tabs.push({
      href: '/yapi/istasyonlar',
      label: i18n.t('structure.tab.stations'),
      exact: false,
    });
  }

  return (
    <nav aria-label={i18n.t('structure.title')} className={ui.tabs}>
      {tabs.map((tab) => {
        const active = tab.exact ? pathname === tab.href : pathname.startsWith(tab.href);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? 'page' : undefined}
            className={`${ui.tabLink} ${active ? ui.tabLinkActive : ''}`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
