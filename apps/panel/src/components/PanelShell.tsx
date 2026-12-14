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
import type { Me } from '../lib/types';
import { ErrorBanner } from './Feedback';
import styles from './PanelShell.module.css';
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
        setMe(data);
        router.refresh();
      } catch (err) {
        setError(err);
      } finally {
        setBusy(false);
      }
    },
    [router],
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
      { href: '/yapi', label: i18n.t('nav.structure'), match: (p) => p.startsWith('/yapi') },
      { href: '/menu', label: i18n.t('nav.menu'), match: (p) => p.startsWith('/menu') },
      { href: '/ayarlar', label: i18n.t('nav.settings'), match: (p) => p.startsWith('/ayarlar') },
    ];
    if (hasPermission('staff.manage')) {
      items.push({
        href: '/personel',
        label: i18n.t('nav.staff'),
        match: (p) => p.startsWith('/personel'),
      });
    }
    items.push({
      href: '/hesap',
      label: i18n.t('nav.account'),
      match: (p) => p.startsWith('/hesap'),
    });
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
        {me.tenant !== null && !canWriteAnything && (
          <div className={`${styles.readOnly} no-print`} data-testid="read-only-banner">
            {i18n.t('app.readOnlyBanner')}
          </div>
        )}
        {needsTenant ? (
          <section className={ui.card} data-testid="tenant-picker">
            <h1 className={ui.pageTitle}>{i18n.t('overview.selectTenantTitle')}</h1>
            <p className={ui.muted}>{i18n.t('overview.selectTenantBody')}</p>
            <div className={ui.stack}>
              {me.memberships.map((m) => (
                <div key={m.tenantId} className={ui.inlineActions}>
                  <button
                    type="button"
                    className={`${ui.button} ${ui.primary}`}
                    disabled={busy}
                    onClick={() => void switchTenant(m.tenantId)}
                  >
                    {m.name} ({i18n.t(`role.${m.role}`)})
                  </button>
                </div>
              ))}
            </div>
          </section>
        ) : (
          <div key={me.tenant?.id ?? 'none'}>{children}</div>
        )}
      </main>
    </SessionContext.Provider>
  );
}
