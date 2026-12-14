'use client';

import { localize, type Currency } from '@qr/domain';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import { diffFields, type FieldDiff } from '../../lib/etag';
import { createIdempotencyKey } from '../../lib/idempotency';
import { canMoveDown, canMoveUp, moveItem } from '../../lib/reorder';
import type { MenuDto, MenuSectionDto, OptionGroupDto, ProductDto } from '../../lib/types';
import { ConflictBanner, ErrorBanner, FieldError, SuccessBanner } from '../Feedback';
import { LocalizedInputs, cleanLocalized } from '../LocalizedInputs';
import ui from '../ui.module.css';
import { MenuItemsPanel } from './MenuItemsPanel';
import { MenuOverridesPanel } from './MenuOverridesPanel';

export function MenuSectionsPanel({
  menu,
  products,
  groups,
  locales,
  currency,
  canWrite,
}: {
  menu: MenuDto;
  products: readonly ProductDto[];
  groups: readonly OptionGroupDto[];
  locales: readonly string[];
  currency: Currency;
  canWrite: boolean;
}) {
  const { i18n } = useI18n();
  const [sections, setSections] = useState<MenuSectionDto[]>([]);
  const [archived, setArchived] = useState<'exclude' | 'include' | 'only'>('exclude');
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const [editing, setEditing] = useState<'new' | MenuSectionDto | null>(null);
  const [slug, setSlug] = useState('');
  const [name, setName] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<readonly FieldDiff[] | null>(null);
  const idemKey = useRef(createIdempotencyKey());

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const { data } = await apiRequest<{ items: MenuSectionDto[] }>(
        `/menus/${menu.id}/sections?archived=${archived}`,
      );
      setSections([...data.items]);
      setSelectedSectionId((prev) =>
        prev && data.items.some((s) => s.id === prev) ? prev : (data.items[0]?.id ?? null),
      );
    } catch (err) {
      setError(err);
    }
  }, [menu.id, archived]);

  useEffect(() => {
    void load();
  }, [load]);

  const startNew = () => {
    setEditing('new');
    setSlug('');
    setName({});
    setDiffs(null);
    setError(undefined);
    idemKey.current = createIdempotencyKey();
  };

  const startEdit = (sec: MenuSectionDto) => {
    setEditing(sec);
    setSlug(sec.id);
    setName({ ...sec.name });
    setDiffs(null);
    setError(undefined);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !canWrite || !editing) return;
    setPending(true);
    setError(undefined);
    setSuccess(null);
    setDiffs(null);
    const cleaned = cleanLocalized(name);
    try {
      if (editing === 'new') {
        await apiRequest<MenuSectionDto>(`/menus/${menu.id}/sections`, {
          method: 'POST',
          idempotencyKey: idemKey.current,
          body: { ...(slug.trim() ? { id: slug.trim() } : {}), name: cleaned },
        });
        idemKey.current = createIdempotencyKey();
      } else {
        await apiRequest<MenuSectionDto>(`/menus/${menu.id}/sections/${editing.id}`, {
          method: 'PATCH',
          ifMatch: editing.version,
          body: { name: cleaned },
        });
      }
      setEditing(null);
      setSuccess(i18n.t('app.saved'));
      await load();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412 && editing !== 'new') {
        const fresh = await apiRequest<MenuSectionDto>(
          `/menus/${menu.id}/sections/${editing.id}`,
        ).catch(() => null);
        if (fresh) {
          setDiffs(diffFields({ name: cleaned }, { name: fresh.data.name }, ['name']));
          startEdit(fresh.data);
          return;
        }
      }
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const toggleArchive = async (sec: MenuSectionDto) => {
    if (pending || !canWrite) return;
    setPending(true);
    setError(undefined);
    try {
      await apiRequest(
        `/menus/${menu.id}/sections/${sec.id}/${sec.archivedAt ? 'restore' : 'archive'}`,
        { method: 'POST', ifMatch: sec.version },
      );
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const activeSections = sections.filter((s) => !s.archivedAt);

  const reorder = async (activeIdx: number, delta: -1 | 1) => {
    if (pending || !canWrite) return;
    const next = moveItem(activeSections, activeIdx, delta);
    setPending(true);
    setError(undefined);
    try {
      await apiRequest(`/menus/${menu.id}/sections/order`, {
        method: 'PUT',
        body: { sectionIds: next.map((s) => s.id) },
      });
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const selectedSection = sections.find((s) => s.id === selectedSectionId) ?? null;
  const fields = fieldErrorsOf(error);

  return (
    <div className={ui.stack}>
      <div className={`${ui.card} ${ui.stack}`}>
        <div className={ui.row}>
          <h2 className={ui.sectionTitle}>
            {i18n.t('menu.sections')} · {menu.name}
          </h2>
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
            <button type="button" className={`${ui.button} ${ui.primary}`} onClick={startNew}>
              {i18n.t('menu.newSection')}
            </button>
          )}
        </div>

        <ErrorBanner error={error} />
        <SuccessBanner message={success} />
        <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />

        {editing && (
          <form onSubmit={(e) => void save(e)} className={`${ui.card} ${ui.stack}`} noValidate>
            {editing === 'new' && (
              <div className={ui.field}>
                <label htmlFor="sec-id">{i18n.t('menu.productId')}</label>
                <input
                  id="sec-id"
                  type="text"
                  className={ui.input}
                  value={slug}
                  disabled={pending}
                  onChange={(e) => setSlug(e.target.value)}
                />
                <FieldError message={fields.id} />
              </div>
            )}
            <LocalizedInputs
              idPrefix="sec-name"
              labelKey="menu.productName"
              locales={locales}
              value={name}
              onChange={setName}
              disabled={pending}
              error={fields.name}
            />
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

        {sections.length === 0 ? (
          <p className={ui.muted}>{i18n.t('app.empty')}</p>
        ) : (
          <div className={ui.tableWrap}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>{i18n.t('structure.name')}</th>
                  <th>{i18n.t('qr.state')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {sections.map((sec) => {
                  const activeIdx = activeSections.findIndex((s) => s.id === sec.id);
                  return (
                    <tr key={sec.id} data-testid={`section-row-${sec.id}`}>
                      <td>
                        <strong>{localize(sec.name, i18n.ui, locales[0] ?? 'tr')}</strong>
                        <div className={ui.muted}>{sec.id}</div>
                      </td>
                      <td>
                        <span className={ui.badge}>
                          {sec.archivedAt ? i18n.t('status.archived') : i18n.t('status.active')}
                        </span>
                      </td>
                      <td>
                        <div className={ui.inlineActions}>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn} ${selectedSectionId === sec.id ? ui.primary : ''}`}
                            onClick={() => setSelectedSectionId(sec.id)}
                            data-testid={`select-section-${sec.id}`}
                          >
                            {i18n.t('menu.sectionItems')}
                          </button>
                          {canWrite && (
                            <>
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
                                    disabled={
                                      pending || !canMoveDown(activeIdx, activeSections.length)
                                    }
                                    onClick={() => void reorder(activeIdx, 1)}
                                  >
                                    {i18n.t('action.moveDown')}
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                className={`${ui.button} ${ui.smallBtn}`}
                                onClick={() => startEdit(sec)}
                              >
                                {i18n.t('action.edit')}
                              </button>
                              <button
                                type="button"
                                className={`${ui.button} ${ui.smallBtn}`}
                                disabled={pending}
                                onClick={() => void toggleArchive(sec)}
                              >
                                {sec.archivedAt
                                  ? i18n.t('action.restore')
                                  : i18n.t('action.archive')}
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selectedSection && (
        <MenuItemsPanel
          key={`${menu.id}:${selectedSection.id}`}
          menuId={menu.id}
          section={selectedSection}
          sections={sections}
          products={products}
          locales={locales}
          currency={currency}
          canWrite={canWrite}
        />
      )}

      <MenuOverridesPanel
        key={`ov:${menu.id}`}
        menuId={menu.id}
        groups={groups}
        locales={locales}
        currency={currency}
        canWrite={canWrite}
      />
    </div>
  );
}
