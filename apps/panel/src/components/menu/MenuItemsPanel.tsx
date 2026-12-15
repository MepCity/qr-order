'use client';

import { localize, type Currency } from '@qr/domain';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { moveItem } from '../../lib/reorder';
import type { MenuItemDto, MenuSectionDto, ProductDto } from '../../lib/types';
import { ErrorBanner, SuccessBanner } from '../Feedback';
import { ArchiveFilterSelect, type ArchiveFilter } from '../FormPrimitives';
import { ReorderButtons } from '../ReorderButtons';
import ui from '../ui.module.css';
import { MenuItemAddForm } from './MenuItemAddForm';
import { MenuItemEditForm } from './MenuItemEditForm';

export function MenuItemsPanel({
  menuId,
  section,
  sections,
  products,
  locales,
  currency,
  canWrite,
}: {
  menuId: string;
  section: MenuSectionDto;
  sections: readonly MenuSectionDto[];
  products: readonly ProductDto[];
  locales: readonly string[];
  currency: Currency;
  canWrite: boolean;
}) {
  const { i18n } = useI18n();
  const [items, setItems] = useState<MenuItemDto[]>([]);
  const [archived, setArchived] = useState<ArchiveFilter>('exclude');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<MenuItemDto | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const { data } = await apiRequest<{ items: MenuItemDto[] }>(
        `/menus/${menuId}/sections/${section.id}/items?archived=${archived}`,
      );
      setItems([...data.items]);
    } catch (err) {
      setError(err);
    }
  }, [menuId, section.id, archived]);

  useEffect(() => {
    void load();
  }, [load]);

  const productName = (id: string) => {
    const found = products.find((p) => p.id === id);
    return found ? localize(found.name, i18n.ui, locales[0] ?? 'tr') : id;
  };

  const toggleArchive = async (item: MenuItemDto) => {
    if (pending || !canWrite) return;
    setPending(true);
    setError(undefined);
    try {
      await apiRequest(
        `/menus/${menuId}/items/${item.productId}/${item.archivedAt ? 'restore' : 'archive'}`,
        { method: 'POST', ifMatch: item.version },
      );
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const activeItems = items.filter((item) => !item.archivedAt);

  const reorder = async (activeIdx: number, delta: -1 | 1) => {
    if (pending || !canWrite) return;
    const next = moveItem(activeItems, activeIdx, delta);
    setPending(true);
    setError(undefined);
    try {
      await apiRequest(`/menus/${menuId}/sections/${section.id}/items/order`, {
        method: 'PUT',
        body: { productIds: next.map((i) => i.productId) },
      });
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className={`${ui.card} ${ui.stack}`} data-testid="menu-items-panel">
      <div className={ui.row}>
        <h3 className={ui.sectionTitleData}>
          {i18n.t('menu.sectionItems')} · {localize(section.name, i18n.ui, locales[0] ?? 'tr')}
        </h3>
        <ArchiveFilterSelect id="items-archived" value={archived} onChange={setArchived} compact />
        {canWrite && (
          <button
            type="button"
            className={`${ui.button} ${ui.primary}`}
            onClick={() => setAdding(true)}
            data-testid="add-menu-item-btn"
          >
            {i18n.t('menu.addItem')}
          </button>
        )}
      </div>

      <ErrorBanner error={error} />
      <SuccessBanner message={success} />

      {adding && (
        <MenuItemAddForm
          menuId={menuId}
          sectionId={section.id}
          products={products}
          locales={locales}
          currency={currency}
          onAdded={async () => {
            setAdding(false);
            setSuccess(i18n.t('app.saved'));
            await load();
          }}
          onCancel={() => setAdding(false)}
        />
      )}

      {editing && (
        <MenuItemEditForm
          key={`${editing.productId}-${editing.version}`}
          menuId={menuId}
          item={editing}
          productLabel={productName(editing.productId)}
          sections={sections}
          locales={locales}
          currency={currency}
          onSaved={async () => {
            setEditing(null);
            setSuccess(i18n.t('app.saved'));
            await load();
          }}
          onCancel={() => setEditing(null)}
        />
      )}

      {items.length === 0 ? (
        <p className={ui.muted}>{i18n.t('app.empty')}</p>
      ) : (
        <div className={ui.tableWrap}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>{i18n.t('menu.selectProduct')}</th>
                <th>{i18n.t('menu.price', { currency })}</th>
                <th>{i18n.t('qr.state')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const activeIdx = activeItems.findIndex((i) => i.productId === item.productId);
                return (
                  <tr key={item.productId} data-testid={`menu-item-${item.productId}`}>
                    <td>
                      <strong>{productName(item.productId)}</strong>
                      <div className={ui.muted}>{item.productId}</div>
                    </td>
                    <td>{i18n.money(item.priceMinor, currency)}</td>
                    <td>
                      {item.archivedAt ? (
                        <span className={ui.badge}>{i18n.t('status.archived')}</span>
                      ) : item.available ? (
                        <span className={`${ui.badge} ${ui.badgeOk}`}>
                          {i18n.t('menu.available')}
                        </span>
                      ) : (
                        <span className={`${ui.badge} ${ui.badgeWarn}`}>
                          {i18n.t('menu.unavailable')}
                        </span>
                      )}
                    </td>
                    <td>
                      {canWrite && (
                        <div className={ui.inlineActions}>
                          {activeIdx >= 0 && (
                            <ReorderButtons
                              index={activeIdx}
                              length={activeItems.length}
                              disabled={pending}
                              onMove={(delta) => void reorder(activeIdx, delta)}
                              testIdPrefix={`item-reorder-${item.productId}`}
                            />
                          )}
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            onClick={() => setEditing(item)}
                            data-testid={`edit-menu-item-${item.productId}`}
                          >
                            {i18n.t('action.edit')}
                          </button>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            disabled={pending}
                            onClick={() => void toggleArchive(item)}
                          >
                            {item.archivedAt ? i18n.t('action.restore') : i18n.t('action.archive')}
                          </button>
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
