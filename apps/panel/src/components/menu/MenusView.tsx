'use client';

import { CURRENCIES, type Currency } from '@qr/domain';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import { diffFields, type FieldDiff } from '../../lib/etag';
import { createIdempotencyKey } from '../../lib/idempotency';
import type { BranchDto, MenuDto, OptionGroupDto, PageDto, ProductDto } from '../../lib/types';
import { ConflictBanner, ErrorBanner, FieldError, SuccessBanner } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { MenuSectionsPanel } from './MenuSectionsPanel';
import { MenuTabs } from './MenuTabs';

export function MenusView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canWrite = hasPermission('menu.write');

  const [menus, setMenus] = useState<MenuDto[]>([]);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [groups, setGroups] = useState<OptionGroupDto[]>([]);
  const [locales, setLocales] = useState<string[]>(['tr', 'en']);
  const [currency, setCurrency] = useState<Currency>('TRY');
  const [archived, setArchived] = useState<'exclude' | 'include' | 'only'>('exclude');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<'new' | MenuDto | null>(null);
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<readonly FieldDiff[] | null>(null);
  const idemKey = useRef(createIdempotencyKey());

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [mn, pr, gr, br] = await Promise.all([
        apiRequest<PageDto<MenuDto>>(`/menus?archived=${archived}&limit=100`),
        apiRequest<PageDto<ProductDto>>('/products?archived=include&limit=100'),
        apiRequest<PageDto<OptionGroupDto>>('/option-groups?archived=include&limit=100'),
        apiRequest<PageDto<BranchDto>>('/branches?limit=100'),
      ]);
      setMenus([...mn.data.items]);
      setProducts([...pr.data.items]);
      setGroups([...gr.data.items]);
      const branchLocales = [...new Set(br.data.items.flatMap((b) => [...b.locales]))];
      if (branchLocales.length > 0) setLocales(branchLocales);
      if (br.data.items[0]) setCurrency(br.data.items[0].currency);
      setSelectedId((prev) =>
        prev && mn.data.items.some((m) => m.id === prev) ? prev : (mn.data.items[0]?.id ?? null),
      );
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [archived]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveMenu = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !canWrite || !editing) return;
    setPending(true);
    setError(undefined);
    setSuccess(null);
    setDiffs(null);
    try {
      if (editing === 'new') {
        const { data } = await apiRequest<MenuDto>('/menus', {
          method: 'POST',
          idempotencyKey: idemKey.current,
          body: { name },
        });
        idemKey.current = createIdempotencyKey();
        setSelectedId(data.id);
      } else {
        await apiRequest<MenuDto>(`/menus/${editing.id}`, {
          method: 'PATCH',
          ifMatch: editing.version,
          body: { name },
        });
      }
      setEditing(null);
      setSuccess(i18n.t('app.saved'));
      await load();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412 && editing !== 'new') {
        const fresh = await apiRequest<MenuDto>(`/menus/${editing.id}`).catch(() => null);
        if (fresh) {
          setDiffs(diffFields({ name }, { name: fresh.data.name }, ['name']));
          setEditing(fresh.data);
          setName(fresh.data.name);
          return;
        }
      }
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const toggleArchive = async (menu: MenuDto) => {
    if (pending || !canWrite) return;
    setPending(true);
    setError(undefined);
    try {
      await apiRequest(`/menus/${menu.id}/${menu.archivedAt ? 'restore' : 'archive'}`, {
        method: 'POST',
        ifMatch: menu.version,
      });
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const selectedMenu = menus.find((m) => m.id === selectedId) ?? null;
  const fields = fieldErrorsOf(error);

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('menu.title')}</h1>
      <MenuTabs />

      <div className={`${ui.card} ${ui.row}`}>
        <div className={ui.field}>
          <label htmlFor="menus-archived">{i18n.t('filter.archived')}</label>
          <select
            id="menus-archived"
            className={ui.select}
            value={archived}
            onChange={(e) => setArchived(e.target.value as 'exclude' | 'include' | 'only')}
          >
            <option value="exclude">{i18n.t('filter.archived.exclude')}</option>
            <option value="include">{i18n.t('filter.archived.include')}</option>
            <option value="only">{i18n.t('filter.archived.only')}</option>
          </select>
        </div>
        <div className={ui.field}>
          <label htmlFor="menus-currency">{i18n.t('menu.branchCurrencyHint')}</label>
          <select
            id="menus-currency"
            className={ui.select}
            value={currency}
            onChange={(e) => setCurrency(e.target.value as Currency)}
          >
            {CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        {canWrite && (
          <button
            type="button"
            className={`${ui.button} ${ui.primary}`}
            onClick={() => {
              setEditing('new');
              setName('');
              setDiffs(null);
              idemKey.current = createIdempotencyKey();
            }}
          >
            {i18n.t('menu.newMenu')}
          </button>
        )}
      </div>

      <ErrorBanner error={error} />
      <SuccessBanner message={success} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />

      {editing && (
        <form onSubmit={(e) => void saveMenu(e)} className={`${ui.card} ${ui.stack}`} noValidate>
          <div className={ui.field}>
            <label htmlFor="menu-name">{i18n.t('menu.menuName')}</label>
            <input
              id="menu-name"
              type="text"
              className={ui.input}
              value={name}
              disabled={pending}
              onChange={(e) => setName(e.target.value)}
            />
            <FieldError message={fields.name} />
          </div>
          <div className={ui.inlineActions}>
            <button type="submit" className={`${ui.button} ${ui.primary}`} disabled={pending}>
              {pending ? i18n.t('action.saving') : i18n.t('action.save')}
            </button>
            <button
              type="button"
              className={ui.button}
              onClick={() => setEditing(null)}
              disabled={pending}
            >
              {i18n.t('action.cancel')}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : menus.length === 0 ? (
        <p className={ui.muted}>{i18n.t('app.empty')}</p>
      ) : (
        <div className={`${ui.card} ${ui.tableWrap}`}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>{i18n.t('menu.menuName')}</th>
                <th>{i18n.t('qr.state')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {menus.map((menu) => (
                <tr key={menu.id} data-testid={`menu-row-${menu.id}`}>
                  <td>
                    <strong>{menu.name}</strong>
                  </td>
                  <td>
                    <span className={ui.badge}>
                      {menu.archivedAt ? i18n.t('status.archived') : i18n.t('status.active')}
                    </span>
                  </td>
                  <td>
                    <div className={ui.inlineActions}>
                      <button
                        type="button"
                        className={`${ui.button} ${ui.smallBtn} ${selectedId === menu.id ? ui.primary : ''}`}
                        onClick={() => setSelectedId(menu.id)}
                        data-testid={`select-menu-${menu.id}`}
                      >
                        {i18n.t('menu.sections')}
                      </button>
                      {canWrite && (
                        <>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            onClick={() => {
                              setEditing(menu);
                              setName(menu.name);
                              setDiffs(null);
                            }}
                          >
                            {i18n.t('action.edit')}
                          </button>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            disabled={pending}
                            onClick={() => void toggleArchive(menu)}
                          >
                            {menu.archivedAt ? i18n.t('action.restore') : i18n.t('action.archive')}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selectedMenu && (
        <MenuSectionsPanel
          key={selectedMenu.id}
          menu={selectedMenu}
          products={products}
          groups={groups}
          locales={locales}
          currency={currency}
          canWrite={canWrite}
        />
      )}
    </div>
  );
}
