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
import type { OptionChoiceDto, OptionGroupDto, ProductDto } from '../../lib/types';
import { ConflictBanner, ErrorBanner, FieldError, SuccessBanner } from '../Feedback';
import { LocalizedInputs, cleanLocalized } from '../LocalizedInputs';
import ui from '../ui.module.css';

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
  const [archived, setArchived] = useState<'exclude' | 'include' | 'only'>('exclude');
  const [editing, setEditing] = useState<'new' | OptionChoiceDto | null>(null);
  const [slug, setSlug] = useState('');
  const [name, setName] = useState<Record<string, string>>({});
  const [deltaMajor, setDeltaMajor] = useState('0.00');
  const [productId, setProductId] = useState('');
  const [available, setAvailable] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [localError, setLocalError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<readonly FieldDiff[] | null>(null);
  const idemKey = useRef(createIdempotencyKey());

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

  const startNew = () => {
    setEditing('new');
    setSlug('');
    setName({});
    setDeltaMajor('0.00');
    setProductId('');
    setAvailable(true);
    setDiffs(null);
    setError(undefined);
    setLocalError(null);
    idemKey.current = createIdempotencyKey();
  };

  const startEdit = (choice: OptionChoiceDto) => {
    setEditing(choice);
    setSlug(choice.id);
    setName({ ...choice.name });
    setDeltaMajor(minorToMajorInput(choice.priceDeltaMinor));
    setProductId(choice.productId ?? '');
    setAvailable(choice.available);
    setDiffs(null);
    setError(undefined);
    setLocalError(null);
  };

  const saveChoice = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !canWrite || !editing) return;
    setError(undefined);
    setLocalError(null);
    setSuccess(null);
    setDiffs(null);
    const parsedDelta = majorToMinor(deltaMajor, currency, { allowZero: true });
    if (!parsedDelta.ok) {
      setLocalError(i18n.t(`money.${parsedDelta.reason}`));
      return;
    }
    const payload = {
      name: cleanLocalized(name),
      priceDeltaMinor: parsedDelta.minor,
      productId: productId || null,
      available,
    };
    setPending(true);
    try {
      if (editing === 'new') {
        await apiRequest<OptionChoiceDto>(`/option-groups/${group.id}/choices`, {
          method: 'POST',
          idempotencyKey: idemKey.current,
          body: { ...(slug.trim() ? { id: slug.trim() } : {}), ...payload },
        });
        idemKey.current = createIdempotencyKey();
      } else {
        await apiRequest<OptionChoiceDto>(`/option-groups/${group.id}/choices/${editing.id}`, {
          method: 'PATCH',
          ifMatch: editing.version,
          body: payload,
        });
      }
      setEditing(null);
      setSuccess(i18n.t('app.saved'));
      await loadChoices();
      await onChanged();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412 && editing !== 'new') {
        const fresh = await apiRequest<OptionChoiceDto>(
          `/option-groups/${group.id}/choices/${editing.id}`,
        ).catch(() => null);
        if (fresh) {
          setDiffs(
            diffFields(
              payload,
              {
                name: fresh.data.name,
                priceDeltaMinor: fresh.data.priceDeltaMinor,
                productId: fresh.data.productId,
                available: fresh.data.available,
              },
              ['name', 'priceDeltaMinor', 'productId', 'available'],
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

  const fields = fieldErrorsOf(error);

  return (
    <div className={`${ui.card} ${ui.stack}`}>
      <div className={ui.row}>
        <h3 className={ui.sectionTitle}>
          {i18n.t('menu.choices')} · {localize(group.name, i18n.ui, locales[0] ?? 'tr')}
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
          <button type="button" className={`${ui.button} ${ui.primary}`} onClick={startNew}>
            {i18n.t('menu.newChoice')}
          </button>
        )}
      </div>

      <ErrorBanner error={error} message={localError} />
      <SuccessBanner message={success} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />

      {editing && (
        <form onSubmit={(e) => void saveChoice(e)} className={`${ui.card} ${ui.stack}`} noValidate>
          {editing === 'new' && (
            <div className={ui.field}>
              <label htmlFor="choice-id">{i18n.t('menu.productId')}</label>
              <input
                id="choice-id"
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
            idPrefix="choice-name"
            labelKey="menu.productName"
            locales={locales}
            value={name}
            onChange={setName}
            disabled={pending}
            error={fields.name}
          />
          <div className={ui.row}>
            <div className={ui.field}>
              <label htmlFor="choice-delta">{i18n.t('menu.priceDelta', { currency })}</label>
              <input
                id="choice-delta"
                type="text"
                inputMode="decimal"
                className={ui.input}
                value={deltaMajor}
                disabled={pending}
                onChange={(e) => setDeltaMajor(e.target.value)}
              />
              <FieldError message={fields.priceDeltaMinor} />
            </div>
            <div className={ui.field}>
              <label htmlFor="choice-product">{i18n.t('menu.componentProduct')}</label>
              <select
                id="choice-product"
                className={ui.select}
                value={productId}
                disabled={pending}
                onChange={(e) => setProductId(e.target.value)}
              >
                <option value="">{i18n.t('menu.noComponent')}</option>
                {products
                  .filter((p) => !p.archivedAt || p.id === productId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {localize(p.name, i18n.ui, locales[0] ?? 'tr')} ({p.id})
                    </option>
                  ))}
              </select>
              <FieldError message={fields.productId} />
            </div>
            <label className={ui.checkboxRow}>
              <input
                type="checkbox"
                checked={available}
                disabled={pending}
                onChange={(e) => setAvailable(e.target.checked)}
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
              onClick={() => setEditing(null)}
              disabled={pending}
            >
              {i18n.t('action.cancel')}
            </button>
          </div>
        </form>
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
                  <tr key={choice.id}>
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
                            <>
                              <button
                                type="button"
                                className={`${ui.button} ${ui.smallBtn}`}
                                disabled={pending || !canMoveUp(activeIdx)}
                                onClick={() => void reorderChoice(activeIdx, -1)}
                              >
                                {i18n.t('action.moveUp')}
                              </button>
                              <button
                                type="button"
                                className={`${ui.button} ${ui.smallBtn}`}
                                disabled={pending || !canMoveDown(activeIdx, activeChoices.length)}
                                onClick={() => void reorderChoice(activeIdx, 1)}
                              >
                                {i18n.t('action.moveDown')}
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            onClick={() => startEdit(choice)}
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
