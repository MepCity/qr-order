'use client';

import { localize, type Currency } from '@qr/domain';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { moveItem } from '../../lib/reorder';
import type { OptionChoiceDto, OptionGroupDto, ProductDto } from '../../lib/types';
import { ErrorBanner, SuccessBanner } from '../Feedback';
import { ArchiveFilterSelect, type ArchiveFilter } from '../FormPrimitives';
import { ReorderButtons } from '../ReorderButtons';
import ui from '../ui.module.css';
import { OptionChoiceForm } from './OptionChoiceForm';

export function OptionChoicesPanel({
  group,
  locales,
  currency,
  products,
  canWrite,
  onChanged,
}: {
  group: OptionGroupDto;
  locales: readonly string[];
  currency: Currency;
  products: readonly ProductDto[];
  canWrite: boolean;
  onChanged: () => Promise<void>;
}) {
  const { i18n } = useI18n();
  const [choices, setChoices] = useState<OptionChoiceDto[]>([]);
  const [archived, setArchived] = useState<ArchiveFilter>('exclude');
  const [editing, setEditing] = useState<'new' | OptionChoiceDto | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);

  const loadChoices = useCallback(async () => {
    setError(undefined);
    try {
      const { data } = await apiRequest<{ items: OptionChoiceDto[] }>(
        `/option-groups/${group.id}/choices?archived=${archived}`,
      );
      setChoices([...data.items]);
    } catch (err) {
      setError(err);
    }
  }, [group.id, archived]);

  useEffect(() => {
    void loadChoices();
  }, [loadChoices]);

  const toggleArchive = async (choice: OptionChoiceDto) => {
    if (pending || !canWrite) return;
    setPending(true);
    setError(undefined);
    try {
      await apiRequest(
        `/option-groups/${group.id}/choices/${choice.id}/${choice.archivedAt ? 'restore' : 'archive'}`,
        { method: 'POST', ifMatch: choice.version },
      );
      await loadChoices();
      await onChanged();
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const activeChoices = choices.filter((c) => !c.archivedAt);

  const reorderChoice = async (activeIndex: number, delta: -1 | 1) => {
    if (pending || !canWrite) return;
    const reordered = moveItem(activeChoices, activeIndex, delta);
    setPending(true);
    setError(undefined);
    try {
      await apiRequest(`/option-groups/${group.id}/choices/order`, {
        method: 'PUT',
        body: { choiceIds: reordered.map((c) => c.id) },
      });
      await loadChoices();
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className={`${ui.card} ${ui.stack}`} data-testid="option-choices-panel">
      <div className={ui.row}>
        <h3 className={ui.sectionTitleData}>
          {i18n.t('menu.choices')} · {localize(group.name, i18n.ui, locales[0] ?? 'tr')}
        </h3>
        <ArchiveFilterSelect
          id="choices-archived"
          value={archived}
          onChange={setArchived}
          compact
        />
        {canWrite && (
          <button
            type="button"
            className={`${ui.button} ${ui.primary}`}
            onClick={() => setEditing('new')}
            data-testid="new-choice-btn"
          >
            {i18n.t('menu.newChoice')}
          </button>
        )}
      </div>

      <ErrorBanner error={error} />
      <SuccessBanner message={success} />

      {editing && (
        <OptionChoiceForm
          key={editing === 'new' ? 'new' : `${editing.id}-${editing.version}`}
          groupId={group.id}
          choice={editing === 'new' ? undefined : editing}
          locales={locales}
          currency={currency}
          products={products}
          onSaved={async () => {
            setEditing(null);
            setSuccess(i18n.t('app.saved'));
            await loadChoices();
            await onChanged();
          }}
          onCancel={() => setEditing(null)}
        />
      )}

      {choices.length === 0 ? (
        <p className={ui.muted}>{i18n.t('app.empty')}</p>
      ) : (
        <div className={ui.tableWrap}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>{i18n.t('structure.name')}</th>
                <th>{i18n.t('menu.priceDelta', { currency })}</th>
                <th>{i18n.t('qr.state')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {choices.map((choice) => {
                const activeIdx = activeChoices.findIndex((c) => c.id === choice.id);
                return (
                  <tr key={choice.id} data-testid={`choice-row-${choice.id}`}>
                    <td>
                      <strong>{localize(choice.name, i18n.ui, locales[0] ?? 'tr')}</strong>
                      <div className={ui.muted}>
                        {choice.id}
                        {choice.productId ? ` → ${choice.productId}` : ''}
                      </div>
                    </td>
                    <td>{i18n.money(choice.priceDeltaMinor, currency)}</td>
                    <td>
                      {choice.archivedAt ? (
                        <span className={ui.badge}>{i18n.t('status.archived')}</span>
                      ) : choice.available ? (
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
                              length={activeChoices.length}
                              disabled={pending}
                              onMove={(delta) => void reorderChoice(activeIdx, delta)}
                              testIdPrefix={`choice-reorder-${choice.id}`}
                            />
                          )}
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            onClick={() => setEditing(choice)}
                          >
                            {i18n.t('action.edit')}
                          </button>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            disabled={pending}
                            onClick={() => void toggleArchive(choice)}
                          >
                            {choice.archivedAt
                              ? i18n.t('action.restore')
                              : i18n.t('action.archive')}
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
