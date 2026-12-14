'use client';

import { localize } from '@qr/domain';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError } from '../../lib/errors';
import { fetchAllPages } from '../../lib/pagination';
import type {
  AreaDto,
  BindingScope,
  BranchDto,
  MenuBindingDto,
  MenuDto,
  PointDto,
} from '../../lib/types';
import { ErrorBanner, SuccessBanner, TruncatedNotice } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { MenuTabs } from './MenuTabs';

interface BindingTarget {
  readonly scope: BindingScope;
  readonly id: string;
  readonly name: string;
}

export function MenuBindingsView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canWrite = hasPermission('menu.write');

  const [targets, setTargets] = useState<BindingTarget[]>([]);
  const [menus, setMenus] = useState<MenuDto[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [bindings, setBindings] = useState<MenuBindingDto[]>([]);
  const [draftMenu, setDraftMenu] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [brPage, arPage, ptPage, mnPage, bd] = await Promise.all([
        fetchAllPages<BranchDto>('/branches'),
        fetchAllPages<AreaDto>('/areas'),
        fetchAllPages<PointDto>('/points'),
        fetchAllPages<MenuDto>('/menus'),
        apiRequest<{ items: MenuBindingDto[] }>('/menu-bindings'),
      ]);
      const [br, ar, pt] = [brPage.items, arPage.items, ptPage.items];
      setTruncated([brPage, arPage, ptPage, mnPage].some((page) => page.truncated));
      const list: BindingTarget[] = [
        ...br.map((b) => ({ scope: 'branch' as const, id: b.id, name: b.name })),
        ...ar.map((a) => ({ scope: 'area' as const, id: a.id, name: a.name })),
        ...pt.map((p) => {
          const branch = br.find((b) => b.id === p.branchId);
          return {
            scope: 'point' as const,
            id: p.id,
            name: localize(p.label, i18n.ui, branch?.defaultLocale ?? 'tr'),
          };
        }),
      ];
      setTargets(list);
      setMenus(mnPage.items);
      setBindings([...bd.data.items]);
      const initial: Record<string, string> = {};
      for (const b of bd.data.items) initial[`${b.scope}:${b.scopeId}`] = b.menuId;
      setDraftMenu(initial);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [i18n.ui]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveBinding = async (target: BindingTarget) => {
    const key = `${target.scope}:${target.id}`;
    const menuId = draftMenu[key] ?? '';
    if (!canWrite || busyKey || !menuId) return;
    const existing = bindings.find((b) => b.scope === target.scope && b.scopeId === target.id);
    setBusyKey(key);
    setError(undefined);
    setSuccess(null);
    try {
      await apiRequest<MenuBindingDto>(`/menu-bindings/${target.scope}/${target.id}`, {
        method: 'PUT',
        ifMatch: existing ? existing.version : 0,
        body: { menuId },
      });
      setSuccess(i18n.t('app.saved'));
      await load();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) await load();
      setError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const removeBinding = async (binding: MenuBindingDto) => {
    const key = `${binding.scope}:${binding.scopeId}`;
    if (!canWrite || busyKey) return;
    setBusyKey(key);
    setError(undefined);
    setSuccess(null);
    try {
      await apiRequest<void>(`/menu-bindings/${binding.scope}/${binding.scopeId}`, {
        method: 'DELETE',
        ifMatch: binding.version,
      });
      setSuccess(i18n.t('app.saved'));
      await load();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) await load();
      setError(err);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('menu.title')}</h1>
      <MenuTabs />
      <ErrorBanner error={error} />
      <TruncatedNotice truncated={truncated} />
      <SuccessBanner message={success} />

      {loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : targets.length === 0 ? (
        <p className={ui.muted}>{i18n.t('app.empty')}</p>
      ) : (
        <div className={`${ui.card} ${ui.tableWrap}`}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>{i18n.t('settings.scope')}</th>
                <th>{i18n.t('settings.node')}</th>
                <th>{i18n.t('menu.bindingMenu')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {targets.map((target) => {
                const key = `${target.scope}:${target.id}`;
                const current = bindings.find(
                  (b) => b.scope === target.scope && b.scopeId === target.id,
                );
                const selected = draftMenu[key] ?? '';
                return (
                  <tr key={key} data-testid={`binding-${key}`}>
                    <td>
                      <span className={ui.badge}>{i18n.t(`settings.scope.${target.scope}`)}</span>
                    </td>
                    <td>
                      <strong>{target.name}</strong>
                    </td>
                    <td>
                      <select
                        aria-label={`${i18n.t('menu.bindingMenu')} · ${target.name}`}
                        className={ui.select}
                        value={selected}
                        disabled={!canWrite || busyKey === key}
                        onChange={(e) =>
                          setDraftMenu((prev) => ({ ...prev, [key]: e.target.value }))
                        }
                      >
                        <option value="">{i18n.t('menu.noBinding')}</option>
                        {menus.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {canWrite && (
                        <div className={ui.inlineActions}>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn} ${ui.primary}`}
                            disabled={busyKey === key || !selected}
                            onClick={() => void saveBinding(target)}
                          >
                            {i18n.t('action.save')}
                          </button>
                          {current && (
                            <button
                              type="button"
                              className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
                              disabled={busyKey === key}
                              onClick={() => void removeBinding(current)}
                            >
                              {i18n.t('action.delete')}
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
