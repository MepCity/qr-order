'use client';

import { localize } from '@qr/domain';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import type { BranchDto, OptionGroupDto, PageDto, ProductDto } from '../../lib/types';
import { ErrorBanner } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { MenuTabs } from './MenuTabs';
import { ProductEditor } from './ProductEditor';

export function ProductsView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canWrite = hasPermission('menu.write');

  const [products, setProducts] = useState<ProductDto[]>([]);
  const [groups, setGroups] = useState<OptionGroupDto[]>([]);
  const [locales, setLocales] = useState<string[]>(['tr', 'en']);
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [archived, setArchived] = useState<'exclude' | 'include' | 'only'>('exclude');
  const [editing, setEditing] = useState<'new' | ProductDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(undefined);

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    const params = new URLSearchParams({ archived, limit: '100' });
    if (query.trim()) params.set('q', query.trim());
    try {
      const [prods, grps, branches] = await Promise.all([
        apiRequest<PageDto<ProductDto>>(`/products?${params.toString()}`),
        apiRequest<PageDto<OptionGroupDto>>('/option-groups?archived=include&limit=100'),
        apiRequest<PageDto<BranchDto>>('/branches?limit=100'),
      ]);
      setProducts([...prods.data.items]);
      setGroups([...grps.data.items]);
      const branchLocales = [...new Set(branches.data.items.flatMap((b) => [...b.locales]))];
      if (branchLocales.length > 0) setLocales(branchLocales);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [archived, query]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleArchive = async (product: ProductDto) => {
    if (busyId || !canWrite) return;
    setBusyId(product.id);
    setError(undefined);
    try {
      await apiRequest<ProductDto>(
        `/products/${product.id}/${product.archivedAt ? 'restore' : 'archive'}`,
        { method: 'POST', ifMatch: product.version },
      );
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusyId(null);
    }
  };

  const runSearch = (e: FormEvent) => {
    e.preventDefault();
    setQuery(searchInput);
  };

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('menu.title')}</h1>
      <MenuTabs />

      <div className={ui.card}>
        <form onSubmit={runSearch} className={ui.row}>
          <div className={ui.field}>
            <label htmlFor="prod-search">{i18n.t('menu.searchProducts')}</label>
            <input
              id="prod-search"
              type="search"
              className={ui.input}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </div>
          <div className={ui.field}>
            <label htmlFor="prod-archived">{i18n.t('filter.archived')}</label>
            <select
              id="prod-archived"
              className={ui.select}
              value={archived}
              onChange={(e) => setArchived(e.target.value as 'exclude' | 'include' | 'only')}
            >
              <option value="exclude">{i18n.t('filter.archived.exclude')}</option>
              <option value="include">{i18n.t('filter.archived.include')}</option>
              <option value="only">{i18n.t('filter.archived.only')}</option>
            </select>
          </div>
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

      <ErrorBanner error={error} />

      {editing && (
        <ProductEditor
          key={editing === 'new' ? 'new' : `${editing.id}-${editing.version}`}
          product={editing === 'new' ? undefined : editing}
          locales={locales}
          allGroups={groups}
          canWrite={canWrite}
          onSaved={async () => {
            await load();
          }}
          onCancel={() => setEditing(null)}
        />
      )}

      {loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : products.length === 0 ? (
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
              {products.map((product) => (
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
                        <span className={`${ui.badge} ${ui.badgeWarn}`}>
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
    </div>
  );
}
