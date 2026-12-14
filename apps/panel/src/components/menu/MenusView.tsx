'use client';

import { CURRENCIES, type Currency } from '@qr/domain';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { fetchAllPages } from '../../lib/pagination';
import type { BranchDto, MenuDto, OptionGroupDto, ProductDto } from '../../lib/types';
import { usePaginatedList } from '../../lib/use-paginated-list';
import { ErrorBanner, SuccessBanner, TruncatedNotice } from '../Feedback';
import { ArchiveFilterSelect, SelectField, type ArchiveFilter } from '../FormPrimitives';
import { LoadMoreBar } from '../ListPrimitives';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { MenuForm } from './MenuForm';
import { MenuSectionsPanel } from './MenuSectionsPanel';
import { MenuTabs } from './MenuTabs';

export function MenusView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canWrite = hasPermission('menu.write');

  const [products, setProducts] = useState<ProductDto[]>([]);
  const [groups, setGroups] = useState<OptionGroupDto[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [locales, setLocales] = useState<string[]>(['tr', 'en']);
  const [currency, setCurrency] = useState<Currency>('TRY');
  const [archived, setArchived] = useState<ArchiveFilter>('exclude');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<'new' | MenuDto | null>(null);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);

  const params = useMemo(() => ({ archived }), [archived]);
  const byId = useCallback((m: MenuDto) => m.id, []);
  const list = usePaginatedList<MenuDto>('/menus', params, byId);

  const loadRefs = useCallback(async () => {
    try {
      const [prPage, grPage, brPage] = await Promise.all([
        fetchAllPages<ProductDto>('/products', { archived: 'include' }),
        fetchAllPages<OptionGroupDto>('/option-groups', { archived: 'include' }),
        fetchAllPages<BranchDto>('/branches'),
      ]);
      const br = brPage.items;
      setProducts(prPage.items);
      setGroups(grPage.items);
      setTruncated(prPage.truncated || grPage.truncated || brPage.truncated);
      const branchLocales = [...new Set(br.flatMap((b) => [...b.locales]))];
      if (branchLocales.length > 0) setLocales(branchLocales);
      if (br[0]) setCurrency(br[0].currency);
    } catch (err) {
      setActionError(err);
    }
  }, []);

  useEffect(() => {
    void loadRefs();
  }, [loadRefs]);

  useEffect(() => {
    setSelectedId((prev) =>
      prev && list.items.some((m) => m.id === prev) ? prev : (list.items[0]?.id ?? null),
    );
  }, [list.items]);

  const toggleArchive = async (menu: MenuDto) => {
    if (pending || !canWrite) return;
    setPending(true);
    setActionError(undefined);
    try {
      await apiRequest(`/menus/${menu.id}/${menu.archivedAt ? 'restore' : 'archive'}`, {
        method: 'POST',
        ifMatch: menu.version,
      });
      await list.reload();
    } catch (err) {
      setActionError(err);
    } finally {
      setPending(false);
    }
  };

  const selectedMenu = list.items.find((m) => m.id === selectedId) ?? null;

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('menu.title')}</h1>
      <MenuTabs />

      <div className={`${ui.card} ${ui.row}`}>
        <ArchiveFilterSelect id="menus-archived" value={archived} onChange={setArchived} />
        <SelectField
          id="menus-currency"
          label={i18n.t('menu.branchCurrencyHint')}
          value={currency}
          onChange={(val) => setCurrency(val as Currency)}
        >
          {CURRENCIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </SelectField>
        {canWrite && (
          <button
            type="button"
            className={`${ui.button} ${ui.primary}`}
            onClick={() => setEditing('new')}
            data-testid="new-menu-btn"
          >
            {i18n.t('menu.newMenu')}
          </button>
        )}
      </div>

      <ErrorBanner error={actionError ?? list.error} />
      <TruncatedNotice truncated={truncated} />
      <SuccessBanner message={success} />

      {editing && (
        <MenuForm
          key={editing === 'new' ? 'new' : `${editing.id}-${editing.version}`}
          menu={editing === 'new' ? undefined : editing}
          onSaved={async (createdId) => {
            if (createdId) setSelectedId(createdId);
            setEditing(null);
            setSuccess(i18n.t('app.saved'));
            await list.reload();
          }}
          onCancel={() => setEditing(null)}
        />
      )}

      {list.loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : list.items.length === 0 ? (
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
              {list.items.map((menu) => (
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
                            onClick={() => setEditing(menu)}
                          >
                            {i18n.t('action.edit')}
                          </button>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            disabled={pending}
                            onClick={() => void toggleArchive(menu)}
                            data-testid={`archive-menu-${menu.id}`}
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

      <LoadMoreBar
        count={list.items.length}
        hasMore={list.nextCursor !== null}
        loadingMore={list.loadingMore}
        onLoadMore={() => void list.loadMore()}
      />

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
