'use client';

import type { StaffAction } from '@qr/domain';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { languageName } from '../i18n';
import { useI18n } from '../i18n/context';
import { UI_LOCALES } from '../i18n/messages';
import { apiRequest, setUnauthorizedHandler } from '../lib/client';
import { pathAfterTenantSwitch, tenantContentKey } from '../lib/tenant-switch';
import type { Me } from '../lib/types';
import { ErrorBanner } from './Feedback';
import styles from './PanelShell.module.css';
import { TenantPickerCard } from './TenantPickerCard';
import ui from './ui.module.css';

interface SessionContextValue {
  readonly me: Me;
  readonly refreshMe: () => Promise<Me | null>;
  readonly switchTenant: (tenantId: string) => Promise<void>;
  readonly hasPermission: (action: StaffAction) => boolean;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside PanelShell');
  return ctx;
}

export function PanelShell({ initialMe, children }: { initialMe: Me; children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { i18n, setLocale } = useI18n();
  const [me, setMe] = useState<Me>(initialMe);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(undefined);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      router.replace('/giris');
    });
    return () => setUnauthorizedHandler(null);
  }, [router]);

  const refreshMe = useCallback(async (): Promise<Me | null> => {
    try {
      const { data } = await apiRequest<Me>('/auth/me');
      setMe(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  const switchTenant = useCallback(
    async (tenantId: string) => {
      setBusy(true);
      setError(undefined);
      try {
        const { data } = await apiRequest<Me>('/auth/tenant', {
          method: 'POST',
          body: { tenantId },
        });
        const next = pathAfterTenantSwitch(pathname);
        if (next !== pathname) {
          // A detail page of the previous tenant cannot load; a full navigation also drops state.
          window.location.assign(next);
          return;
        }
        // The content below is keyed by tenant, so this remounts every page with empty state.
        setMe(data);
        router.refresh();
      } catch (err) {
        setError(err);
      } finally {
        setBusy(false);
      }
    },
    [router, pathname],
  );

  const signOut = async () => {
    setBusy(true);
    try {
      await apiRequest<void>('/auth/logout', { method: 'POST' });
    } catch {
      // Cookie is cleared regardless of session state.
    } finally {
      router.replace('/giris');
    }
  };

  const hasPermission = useCallback(
    (action: StaffAction) => me.permissions.includes(action),
    [me.permissions],
  );

  const canWriteAnything =
    hasPermission('structure.write') ||
    hasPermission('menu.write') ||
    hasPermission('settings.write') ||
    hasPermission('staff.manage');

  const navItems = useMemo(() => {
    const items: { href: string; label: string; match: (p: string) => boolean }[] = [
      { href: '/', label: i18n.t('nav.overview'), match: (p) => p === '/' },
    ];
    const add = (href: string, key: Parameters<typeof i18n.t>[0]) =>
      items.push({ href, label: i18n.t(key), match: (p) => p.startsWith(href) });
    if (hasPermission('orders.read')) add('/operasyon', 'nav.operations');
    if (hasPermission('payments.read')) {
      add('/odemeler', 'nav.payments');
      add('/gun-sonu', 'nav.dayEnd');
    }
    add('/yapi', 'nav.structure');
    add('/menu', 'nav.menu');
    items.push({
      href: '/ayarlar',
      label: i18n.t('nav.settings'),
      match: (p) => p === '/ayarlar',
    });
    if (hasPermission('payments.configure')) add('/ayarlar/odeme', 'nav.paymentAccount');
    if (hasPermission('staff.manage')) add('/personel', 'nav.staff');
    if (hasPermission('audit.read')) add('/denetim', 'nav.audit');
    add('/hesap', 'nav.account');
    return items;
  }, [hasPermission, i18n]);

  const value = useMemo(
    () => ({ me, refreshMe, switchTenant, hasPermission }),
    [me, refreshMe, switchTenant, hasPermission],
  );

  const needsTenant = me.tenant === null && pathname !== '/hesap';

  return (
    <SessionContext.Provider value={value}>
      <a href="#main-content" className={`${styles.skip} no-print`}>
        {i18n.t('app.skipToContent')}
      </a>
      <header className={`${styles.header} no-print`}>
        <div className={styles.headerInner}>
          <div className={styles.brandRow}>
            <Link href="/" className={styles.title}>
              {i18n.t('app.title')}
            </Link>
            <nav aria-label={i18n.t('app.navLabel')} className={styles.nav}>
              {navItems.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={item.match(pathname) ? 'page' : undefined}
                  className={`${styles.navLink} ${item.match(pathname) ? styles.navActive : ''}`}
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          </div>
          <div className={styles.controls}>
            {me.memberships.length > 1 ? (
              <select
                aria-label={i18n.t('app.switchTenant')}
                className={styles.controlSelect}
                value={me.tenant?.id ?? ''}
                disabled={busy}
                onChange={(e) => {
                  if (e.target.value) void switchTenant(e.target.value);
                }}
              >
                {!me.tenant && <option value="">{i18n.t('app.noTenantSelected')}</option>}
                {me.memberships.map((m) => (
                  <option key={m.tenantId} value={m.tenantId}>
                    {m.name} ({i18n.t(`role.${m.role}`)})
                  </option>
                ))}
              </select>
            ) : me.tenant ? (
              <span className={ui.badge} data-testid="active-tenant-badge">
                {me.tenant.name}
                {me.role ? ` · ${i18n.t(`role.${me.role}`)}` : ''}
              </span>
            ) : null}
            <select
              aria-label={i18n.t('app.language')}
              className={styles.controlSelect}
              value={i18n.ui}
              onChange={(e) => setLocale(e.target.value)}
            >
              {UI_LOCALES.map((loc) => (
                <option key={loc} value={loc}>
                  {languageName(loc)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={`${ui.button} ${ui.smallBtn}`}
              onClick={() => void signOut()}
              disabled={busy}
              data-testid="sign-out-btn"
            >
              {i18n.t('app.signOut')}
            </button>
          </div>
        </div>
      </header>
      <main id="main-content" className={styles.main}>
        <ErrorBanner error={error} />
        {me.tenant !== null &&
          !canWriteAnything &&
          !(pathname.startsWith('/operasyon') && hasPermission('orders.manage')) && (
            <div className={`${styles.readOnly} no-print`} data-testid="read-only-banner">
              {i18n.t('app.readOnlyBanner')}
            </div>
          )}
        {needsTenant ? (
          <TenantPickerCard
            memberships={me.memberships}
            busy={busy}
            onSelect={(tenantId) => void switchTenant(tenantId)}
          />
        ) : (
          <div key={tenantContentKey(me.tenant?.id)}>{children}</div>
        )}
      </main>
    </SessionContext.Provider>
  );
}
