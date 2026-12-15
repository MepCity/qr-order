'use client';

import { localize, type Currency } from '@qr/domain';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { moveItem } from '../../lib/reorder';
import type { MenuDto, MenuSectionDto, OptionGroupDto, ProductDto } from '../../lib/types';
import { ErrorBanner, SuccessBanner } from '../Feedback';
import { ArchiveFilterSelect, type ArchiveFilter } from '../FormPrimitives';
import { ReorderButtons } from '../ReorderButtons';
import ui from '../ui.module.css';
import { MenuItemsPanel } from './MenuItemsPanel';
import { MenuOverridesPanel } from './MenuOverridesPanel';
import { MenuSectionForm } from './MenuSectionForm';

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
  const [archived, setArchived] = useState<ArchiveFilter>('exclude');
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const [editing, setEditing] = useState<'new' | MenuSectionDto | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);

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

  return (
    <div className={ui.stack}>
      <div className={`${ui.card} ${ui.stack}`}>
        <div className={ui.row}>
          <h2 className={ui.sectionTitleData}>
            {i18n.t('menu.sections')} · {menu.name}
          </h2>
          <ArchiveFilterSelect
            id="sections-archived"
            value={archived}
            onChange={setArchived}
            compact
          />
          {canWrite && (
            <button
              type="button"
              className={`${ui.button} ${ui.primary}`}
              onClick={() => setEditing('new')}
              data-testid="new-section-btn"
            >
              {i18n.t('menu.newSection')}
            </button>
          )}
        </div>

        <ErrorBanner error={error} />
        <SuccessBanner message={success} />

        {editing && (
          <MenuSectionForm
            key={editing === 'new' ? 'new' : `${editing.id}-${editing.version}`}
            menuId={menu.id}
            section={editing === 'new' ? undefined : editing}
            locales={locales}
            onSaved={async () => {
              setEditing(null);
              setSuccess(i18n.t('app.saved'));
              await load();
            }}
            onCancel={() => setEditing(null)}
          />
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
                                <ReorderButtons
                                  index={activeIdx}
                                  length={activeSections.length}
                                  disabled={pending}
                                  onMove={(delta) => void reorder(activeIdx, delta)}
                                  testIdPrefix={`section-reorder-${sec.id}`}
                                />
                              )}
                              <button
                                type="button"
                                className={`${ui.button} ${ui.smallBtn}`}
                                onClick={() => setEditing(sec)}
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
