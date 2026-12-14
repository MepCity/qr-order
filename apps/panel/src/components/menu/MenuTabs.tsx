'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useI18n } from '../../i18n/context';
import ui from '../ui.module.css';

export function MenuTabs() {
  const pathname = usePathname();
  const { i18n } = useI18n();
  const tabs = [
    { href: '/menu', label: i18n.t('menu.tab.products'), exact: true },
    { href: '/menu/secenekler', label: i18n.t('menu.tab.options'), exact: false },
    { href: '/menu/menuler', label: i18n.t('menu.tab.menus'), exact: false },
    { href: '/menu/baglar', label: i18n.t('menu.tab.bindings'), exact: false },
  ];
  return (
    <nav aria-label={i18n.t('menu.title')} className={ui.tabs}>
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
