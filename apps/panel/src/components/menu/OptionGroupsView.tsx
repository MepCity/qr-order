'use client';

import { localize, type Currency } from '@qr/domain';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { fetchAllPages } from '../../lib/pagination';
import type { BranchDto, OptionGroupDto, ProductDto } from '../../lib/types';
import { usePaginatedList } from '../../lib/use-paginated-list';
import { ErrorBanner, SuccessBanner, TruncatedNotice } from '../Feedback';
import { ArchiveFilterSelect, type ArchiveFilter } from '../FormPrimitives';
import { LoadMoreBar } from '../ListPrimitives';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { MenuTabs } from './MenuTabs';
import { OptionChoicesPanel } from './OptionChoicesPanel';
import { OptionGroupForm } from './OptionGroupForm';

export function OptionGroupsView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canWrite = hasPermission('menu.write');

  const [products, setProducts] = useState<ProductDto[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [locales, setLocales] = useState<string[]>(['tr', 'en']);
  const [currency, setCurrency] = useState<Currency>('TRY');
  const [archived, setArchived] = useState<ArchiveFilter>('exclude');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<'new' | OptionGroupDto | null>(null);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);

  const params = useMemo(() => ({ archived }), [archived]);
  const byId = useCallback((g: OptionGroupDto) => g.id, []);
  const list = usePaginatedList<OptionGroupDto>('/option-groups', params, byId);

  const loadRefs = useCallback(async () => {
    try {
      const [prodPage, branchPage] = await Promise.all([
        fetchAllPages<ProductDto>('/products', { archived: 'include' }),
        fetchAllPages<BranchDto>('/branches'),
      ]);
      const branches = branchPage.items;
      setProducts(prodPage.items);
      setTruncated(prodPage.truncated || branchPage.truncated);
      const branchLocales = [...new Set(branches.flatMap((b) => [...b.locales]))];
      if (branchLocales.length > 0) setLocales(branchLocales);
      if (branches[0]) setCurrency(branches[0].currency);
    } catch (err) {
      setActionError(err);
    }
  }, []);

  useEffect(() => {
    void loadRefs();
  }, [loadRefs]);

  const toggleArchive = async (group: OptionGroupDto) => {
    if (pending || !canWrite) return;
    setPending(true);
    setActionError(undefined);
    try {
      await apiRequest(`/option-groups/${group.id}/${group.archivedAt ? 'restore' : 'archive'}`, {
        method: 'POST',
        ifMatch: group.version,
      });
      await list.reload();
    } catch (err) {
      setActionError(err);
    } finally {
      setPending(false);
    }
  };

  const selectedGroup = list.items.find((g) => g.id === selectedId) ?? null;

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('menu.title')}</h1>
      <MenuTabs />

      <div className={`${ui.card} ${ui.row}`}>
        <ArchiveFilterSelect id="opt-archived" value={archived} onChange={setArchived} />
        {canWrite && (
          <button
            type="button"
            className={`${ui.button} ${ui.primary}`}
            onClick={() => setEditing('new')}
            data-testid="new-option-group-btn"
          >
            {i18n.t('menu.newOptionGroup')}
          </button>
        )}
      </div>

      <ErrorBanner error={actionError ?? list.error} />
      <TruncatedNotice truncated={truncated} />
      <SuccessBanner message={success} />

      {editing && (
        <OptionGroupForm
          key={editing === 'new' ? 'new' : `${editing.id}-${editing.version}`}
          group={editing === 'new' ? undefined : editing}
          locales={locales}
          onSaved={async () => {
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
                <th>{i18n.t('structure.name')}</th>
                <th>
                  {i18n.t('menu.minSelect')} / {i18n.t('menu.maxSelect')}
                </th>
                <th>{i18n.t('qr.state')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.items.map((group) => (
                <tr key={group.id} data-testid={`option-group-row-${group.id}`}>
                  <td>
                    <strong>{localize(group.name, i18n.ui, locales[0] ?? 'tr')}</strong>
                    <div className={ui.muted}>{group.id}</div>
                  </td>
                  <td>
                    {group.min}–{group.max}
                  </td>
                  <td>
                    <div className={ui.inlineActions}>
                      {group.archivedAt && (
                        <span className={ui.badge}>{i18n.t('status.archived')}</span>
                      )}
                      {group.sellableChoices !== undefined && (
                        <span className={ui.badge}>
                          {i18n.t('menu.sellableChoices', { count: group.sellableChoices })}
                        </span>
                      )}
                      {group.satisfiable === false && (
                        <span className={`${ui.badge} ${ui.badgeWarn}`}>
                          {i18n.t('menu.unsatisfiable')}
                        </span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className={ui.inlineActions}>
                      <button
                        type="button"
                        className={`${ui.button} ${ui.smallBtn}`}
                        onClick={() => setSelectedId(group.id)}
                        data-testid={`select-group-${group.id}`}
                      >
                        {i18n.t('menu.choices')}
                      </button>
                      {canWrite && (
                        <>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            onClick={() => setEditing(group)}
                          >
                            {i18n.t('action.edit')}
                          </button>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            disabled={pending}
                            onClick={() => void toggleArchive(group)}
                          >
                            {group.archivedAt ? i18n.t('action.restore') : i18n.t('action.archive')}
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

      {selectedGroup && (
        <OptionChoicesPanel
          key={selectedGroup.id}
          group={selectedGroup}
          locales={locales}
          currency={currency}
          products={products}
          canWrite={canWrite}
          onChanged={list.reload}
        />
      )}
    </div>
  );
}
