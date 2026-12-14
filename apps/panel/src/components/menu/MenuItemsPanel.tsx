'use client';

import { localize, type Currency } from '@qr/domain';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import { diffFields, type FieldDiff } from '../../lib/etag';
import { createIdempotencyKey } from '../../lib/idempotency';
import { majorToMinor, minorToMajorInput } from '../../lib/money';
import { canMoveDown, canMoveUp, moveItem } from '../../lib/reorder';
import type { MenuItemDto, MenuSectionDto, ProductDto } from '../../lib/types';
import { ConflictBanner, ErrorBanner, FieldError, SuccessBanner } from '../Feedback';
import ui from '../ui.module.css';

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
  const [archived, setArchived] = useState<'exclude' | 'include' | 'only'>('exclude');
  const [adding, setAdding] = useState(false);
  const [newProductId, setNewProductId] = useState('');
  const [newPriceMajor, setNewPriceMajor] = useState('');
  const [newAvailable, setNewAvailable] = useState(true);

  const [editing, setEditing] = useState<MenuItemDto | null>(null);
  const [editPriceMajor, setEditPriceMajor] = useState('');
  const [editAvailable, setEditAvailable] = useState(true);
  const [editSectionId, setEditSectionId] = useState('');

  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [localError, setLocalError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<readonly FieldDiff[] | null>(null);
  const idemKey = useRef(createIdempotencyKey());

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

  const addItem = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !canWrite) return;
    setError(undefined);
    setLocalError(null);
    setSuccess(null);
    const parsed = majorToMinor(newPriceMajor, currency);
    if (!parsed.ok) {
      setLocalError(i18n.t(`money.${parsed.reason}`));
      return;
    }
    setPending(true);
    try {
      await apiRequest<MenuItemDto>(`/menus/${menuId}/sections/${section.id}/items`, {
        method: 'POST',
        idempotencyKey: idemKey.current,
        body: { productId: newProductId, priceMinor: parsed.minor, available: newAvailable },
      });
      idemKey.current = createIdempotencyKey();
      setAdding(false);
      setNewProductId('');
      setNewPriceMajor('');
      setSuccess(i18n.t('app.saved'));
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const startEdit = (item: MenuItemDto) => {
    setEditing(item);
    setEditPriceMajor(minorToMajorInput(item.priceMinor));
    setEditAvailable(item.available);
    setEditSectionId(item.sectionId);
    setDiffs(null);
    setError(undefined);
    setLocalError(null);
  };

  const saveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !canWrite || !editing) return;
    setError(undefined);
    setLocalError(null);
    setSuccess(null);
    setDiffs(null);
    const parsed = majorToMinor(editPriceMajor, currency);
    if (!parsed.ok) {
      setLocalError(i18n.t(`money.${parsed.reason}`));
      return;
    }
    const payload = {
      priceMinor: parsed.minor,
      available: editAvailable,
      sectionId: editSectionId,
    };
    setPending(true);
    try {
      await apiRequest<MenuItemDto>(`/menus/${menuId}/items/${editing.productId}`, {
        method: 'PATCH',
        ifMatch: editing.version,
        body: payload,
      });
      setEditing(null);
      setSuccess(i18n.t('app.saved'));
      await load();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) {
        const fresh = await apiRequest<MenuItemDto>(
          `/menus/${menuId}/items/${editing.productId}`,
        ).catch(() => null);
        if (fresh) {
          setDiffs(
            diffFields(
              payload,
              {
                priceMinor: fresh.data.priceMinor,
                available: fresh.data.available,
                sectionId: fresh.data.sectionId,
              },
              ['priceMinor', 'available', 'sectionId'],
            ),
          );
          startEdit(fresh.data);
          return;
        }
      }
      setError(err);
    } finally {
      setPending(false);
    }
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

  const fields = fieldErrorsOf(error);

  return (
    <div className={`${ui.card} ${ui.stack}`} data-testid="menu-items-panel">
      <div className={ui.row}>
        <h3 className={ui.sectionTitle}>
          {i18n.t('menu.sectionItems')} · {localize(section.name, i18n.ui, locales[0] ?? 'tr')}
        </h3>
        <select
          aria-label={i18n.t('filter.archived')}
          className={ui.select}
          value={archived}
          onChange={(e) => setArchived(e.target.value as 'exclude' | 'include' | 'only')}
        >
          <option value="exclude">{i18n.t('filter.archived.exclude')}</option>
          <option value="include">{i18n.t('filter.archived.include')}</option>
          <option value="only">{i18n.t('filter.archived.only')}</option>
        </select>
        {canWrite && (
          <button
            type="button"
            className={`${ui.button} ${ui.primary}`}
            onClick={() => {
              setAdding(true);
              idemKey.current = createIdempotencyKey();
            }}
          >
            {i18n.t('menu.addItem')}
          </button>
        )}
      </div>

      <ErrorBanner error={error} message={localError} />
      <SuccessBanner message={success} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />

      {adding && (
        <form onSubmit={(e) => void addItem(e)} className={`${ui.card} ${ui.stack}`} noValidate>
          <div className={ui.row}>
            <div className={ui.field}>
              <label htmlFor="add-item-product">{i18n.t('menu.selectProduct')}</label>
              <select
                id="add-item-product"
                className={ui.select}
                value={newProductId}
                disabled={pending}
                onChange={(e) => setNewProductId(e.target.value)}
              >
                <option value="">{i18n.t('action.select')}</option>
                {products
                  .filter((p) => !p.archivedAt)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {localize(p.name, i18n.ui, locales[0] ?? 'tr')} ({p.id})
                    </option>
                  ))}
              </select>
              <FieldError message={fields.productId} />
            </div>
            <div className={ui.field}>
              <label htmlFor="add-item-price">{i18n.t('menu.price', { currency })}</label>
              <input
                id="add-item-price"
                type="text"
                inputMode="decimal"
                className={ui.input}
                value={newPriceMajor}
                disabled={pending}
                onChange={(e) => setNewPriceMajor(e.target.value)}
              />
              <FieldError message={fields.priceMinor} />
            </div>
            <label className={ui.checkboxRow}>
              <input
                type="checkbox"
                checked={newAvailable}
                disabled={pending}
                onChange={(e) => setNewAvailable(e.target.checked)}
              />
              <span>{i18n.t('menu.available')}</span>
            </label>
          </div>
          <div className={ui.inlineActions}>
            <button type="submit" className={`${ui.button} ${ui.primary}`} disabled={pending}>
              {pending ? i18n.t('action.saving') : i18n.t('action.save')}
            </button>
            <button
              type="button"
              className={ui.button}
              onClick={() => setAdding(false)}
              disabled={pending}
            >
              {i18n.t('action.cancel')}
            </button>
          </div>
        </form>
      )}

      {editing && (
        <form
          onSubmit={(e) => void saveEdit(e)}
          className={`${ui.card} ${ui.stack}`}
          noValidate
          data-testid="menu-item-edit-form"
        >
          <strong>{productName(editing.productId)}</strong>
          <div className={ui.row}>
            <div className={ui.field}>
              <label htmlFor="edit-item-price">{i18n.t('menu.price', { currency })}</label>
              <input
                id="edit-item-price"
                type="text"
                inputMode="decimal"
                className={ui.input}
                value={editPriceMajor}
                disabled={pending}
                onChange={(e) => setEditPriceMajor(e.target.value)}
                data-testid="edit-item-price-input"
              />
              <FieldError message={fields.priceMinor} />
            </div>
            <div className={ui.field}>
              <label htmlFor="edit-item-section">{i18n.t('menu.moveSection')}</label>
              <select
                id="edit-item-section"
                className={ui.select}
                value={editSectionId}
                disabled={pending}
                onChange={(e) => setEditSectionId(e.target.value)}
              >
                {sections
                  .filter((s) => !s.archivedAt || s.id === editSectionId)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {localize(s.name, i18n.ui, locales[0] ?? 'tr')}
                    </option>
                  ))}
              </select>
            </div>
            <label className={ui.checkboxRow}>
              <input
                type="checkbox"
                checked={editAvailable}
                disabled={pending}
                onChange={(e) => setEditAvailable(e.target.checked)}
              />
              <span>{i18n.t('menu.available')}</span>
            </label>
          </div>
          <div className={ui.inlineActions}>
            <button
              type="submit"
              className={`${ui.button} ${ui.primary}`}
              disabled={pending}
              data-testid="save-menu-item-btn"
            >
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
                            <>
                              <button
                                type="button"
                                className={`${ui.button} ${ui.smallBtn}`}
                                disabled={pending || !canMoveUp(activeIdx)}
                                onClick={() => void reorder(activeIdx, -1)}
                              >
                                {i18n.t('action.moveUp')}
                              </button>
                              <button
                                type="button"
                                className={`${ui.button} ${ui.smallBtn}`}
                                disabled={pending || !canMoveDown(activeIdx, activeItems.length)}
                                onClick={() => void reorder(activeIdx, 1)}
                              >
                                {i18n.t('action.moveDown')}
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            onClick={() => startEdit(item)}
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
