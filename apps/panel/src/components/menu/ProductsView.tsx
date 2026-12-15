'use client';

import { localize } from '@qr/domain';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { useDebouncedValue } from '../../lib/debounce';
import { fetchAllPages } from '../../lib/pagination';
import type { BranchDto, OptionGroupDto, ProductDto } from '../../lib/types';
import { usePaginatedList } from '../../lib/use-paginated-list';
import { ErrorBanner, TruncatedNotice } from '../Feedback';
import { ArchiveFilterSelect, TextField, type ArchiveFilter } from '../FormPrimitives';
import { LoadMoreBar } from '../ListPrimitives';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { MenuTabs } from './MenuTabs';
import { ProductEditor } from './ProductEditor';

const SEARCH_DEBOUNCE_MS = 250;

export function ProductsView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canWrite = hasPermission('menu.write');

  const [groups, setGroups] = useState<OptionGroupDto[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [locales, setLocales] = useState<string[]>(['tr', 'en']);
  const [searchInput, setSearchInput] = useState('');
  const [flushedQuery, setFlushedQuery] = useState<string | null>(null);
  const [archived, setArchived] = useState<ArchiveFilter>('exclude');
  const [editing, setEditing] = useState<'new' | ProductDto | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(undefined);

  const debouncedInput = useDebouncedValue(searchInput, SEARCH_DEBOUNCE_MS);
  const effectiveQuery = (flushedQuery ?? debouncedInput).trim();

  const params = useMemo(
    () => ({ archived, q: effectiveQuery || undefined }),
    [archived, effectiveQuery],
  );
  const byId = useCallback((p: ProductDto) => p.id, []);
  const list = usePaginatedList<ProductDto>('/products', params, byId);

  const loadRefs = useCallback(async () => {
    try {
      const [grpPage, branchPage] = await Promise.all([
        fetchAllPages<OptionGroupDto>('/option-groups', { archived: 'include' }),
        fetchAllPages<BranchDto>('/branches'),
      ]);
      const branches = branchPage.items;
      setGroups(grpPage.items);
      setTruncated(grpPage.truncated || branchPage.truncated);
      const branchLocales = [...new Set(branches.flatMap((b) => [...b.locales]))];
      if (branchLocales.length > 0) setLocales(branchLocales);
    } catch (err) {
      setActionError(err);
    }
  }, []);

  useEffect(() => {
    void loadRefs();
  }, [loadRefs]);

  const toggleArchive = async (product: ProductDto) => {
    if (busyId || !canWrite) return;
    setBusyId(product.id);
    setActionError(undefined);
    try {
      await apiRequest<ProductDto>(
        `/products/${product.id}/${product.archivedAt ? 'restore' : 'archive'}`,
        { method: 'POST', ifMatch: product.version },
      );
      await list.reload();
    } catch (err) {
      setActionError(err);
    } finally {
      setBusyId(null);
    }
  };

  const runSearch = (e: FormEvent) => {
    e.preventDefault();
    setFlushedQuery(searchInput);
  };

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('menu.title')}</h1>
      <MenuTabs />

      <div className={ui.card}>
        <form onSubmit={runSearch} className={ui.row}>
          <TextField
            id="prod-search"
            label={i18n.t('menu.searchProducts')}
            type="search"
            value={searchInput}
            onChange={(val) => {
              setFlushedQuery(null);
              setSearchInput(val);
            }}
          />
          <ArchiveFilterSelect id="prod-archived" value={archived} onChange={setArchived} />
          <button type="submit" className={ui.button}>
            {i18n.t('action.search')}
          </button>
          {canWrite && (
            <button
              type="button"
              className={`${ui.button} ${ui.primary}`}
              onClick={() => setEditing('new')}
              data-testid="new-product-btn"
            >
              {i18n.t('menu.newProduct')}
            </button>
          )}
        </form>
      </div>

      <ErrorBanner error={actionError ?? list.error} />
      <TruncatedNotice truncated={truncated} />

      {editing && (
        <ProductEditor
          key={editing === 'new' ? 'new' : `${editing.id}-${editing.version}`}
          product={editing === 'new' ? undefined : editing}
          locales={locales}
          allGroups={groups}
          canWrite={canWrite}
          onSaved={async () => {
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
                <th>{i18n.t('structure.name')}</th>
                <th>{i18n.t('menu.station')}</th>
                <th>{i18n.t('qr.state')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.items.map((product) => (
                <tr key={product.id} data-testid={`product-row-${product.id}`}>
                  <td>
                    <strong>{localize(product.name, i18n.ui, locales[0] ?? 'tr')}</strong>
                    <div className={ui.muted}>{product.id}</div>
                  </td>
                  <td>
                    {product.station} · {product.taxRateBp} bp
                  </td>
                  <td>
                    <div className={ui.inlineActions}>
                      {product.archivedAt ? (
                        <span className={ui.badge}>{i18n.t('status.archived')}</span>
                      ) : product.orderable === false ? (
                        <span className={`${ui.badgeData} ${ui.badgeWarn}`}>
                          {i18n.t('menu.notOrderable', {
                            groups: (product.unsatisfiedGroupIds ?? []).join(', '),
                          })}
                        </span>
                      ) : (
                        <span className={`${ui.badge} ${ui.badgeOk}`}>
                          {i18n.t('menu.orderable')}
                        </span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className={ui.inlineActions}>
                      <button
                        type="button"
                        className={`${ui.button} ${ui.smallBtn}`}
                        onClick={() => setEditing(product)}
                        data-testid={`edit-product-${product.id}`}
                      >
                        {i18n.t('action.edit')}
                      </button>
                      {canWrite && (
                        <button
                          type="button"
                          className={`${ui.button} ${ui.smallBtn}`}
                          disabled={busyId === product.id}
                          onClick={() => void toggleArchive(product)}
                        >
                          {product.archivedAt ? i18n.t('action.restore') : i18n.t('action.archive')}
                        </button>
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
    </div>
  );
}
