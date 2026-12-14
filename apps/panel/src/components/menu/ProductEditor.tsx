'use client';

import { localize } from '@qr/domain';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import { diffFields, type FieldDiff } from '../../lib/etag';
import { createIdempotencyKey } from '../../lib/idempotency';
import { canMoveDown, canMoveUp, moveItem } from '../../lib/reorder';
import type { OptionGroupDto, ProductDto, ProductOptionGroupDto } from '../../lib/types';
import { ConflictBanner, ErrorBanner, FieldError, SuccessBanner } from '../Feedback';
import { LocalizedInputs, cleanLocalized } from '../LocalizedInputs';
import ui from '../ui.module.css';

export function ProductEditor({
  product,
  locales,
  allGroups,
  canWrite,
  onSaved,
  onCancel,
}: {
  product?: ProductDto | undefined;
  locales: readonly string[];
  allGroups: readonly OptionGroupDto[];
  canWrite: boolean;
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [current, setCurrent] = useState<ProductDto | undefined>(product);
  const [slug, setSlug] = useState(product?.id ?? '');
  const [name, setName] = useState<Record<string, string>>({ ...(product?.name ?? {}) });
  const [description, setDescription] = useState<Record<string, string>>({
    ...(product?.description ?? {}),
  });
  const [taxRateBp, setTaxRateBp] = useState(String(product?.taxRateBp ?? 1000));
  const [station, setStation] = useState(product?.station ?? 'BAR');
  const [attachedIds, setAttachedIds] = useState<string[]>([]);
  const [addGroupId, setAddGroupId] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<readonly FieldDiff[] | null>(null);
  const idemKey = useRef(createIdempotencyKey());

  useEffect(() => {
    if (!current) return;
    void (async () => {
      try {
        const { data } = await apiRequest<{ items: ProductOptionGroupDto[] }>(
          `/products/${current.id}/option-groups`,
        );
        setAttachedIds(data.items.map((item) => item.groupId));
      } catch {
        // Ignore secondary load error; main error banner handles mutations.
      }
    })();
  }, [current]);

  const fields = fieldErrorsOf(error);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !canWrite) return;
    setPending(true);
    setError(undefined);
    setSuccess(null);
    setDiffs(null);
    const cleanedName = cleanLocalized(name);
    const cleanedDesc = cleanLocalized(description);
    const parsedTax = Number.parseInt(taxRateBp.trim(), 10);
    const payload = {
      name: cleanedName,
      description: Object.keys(cleanedDesc).length > 0 ? cleanedDesc : null,
      taxRateBp: Number.isNaN(parsedTax) ? -1 : parsedTax,
      station: station.trim(),
    };
    try {
      if (current) {
        const { data } = await apiRequest<ProductDto>(`/products/${current.id}`, {
          method: 'PATCH',
          ifMatch: current.version,
          body: payload,
        });
        setCurrent(data);
        setSuccess(i18n.t('app.saved'));
        await onSaved();
      } else {
        const { data } = await apiRequest<ProductDto>('/products', {
          method: 'POST',
          idempotencyKey: idemKey.current,
          body: {
            ...(slug.trim() ? { id: slug.trim() } : {}),
            ...payload,
          },
        });
        idemKey.current = createIdempotencyKey();
        setCurrent(data);
        setSuccess(i18n.t('app.saved'));
        await onSaved();
      }
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412 && current) {
        const fresh = await apiRequest<ProductDto>(`/products/${current.id}`).catch(() => null);
        if (fresh) {
          setDiffs(
            diffFields(
              payload,
              {
                name: fresh.data.name,
                description: fresh.data.description,
                taxRateBp: fresh.data.taxRateBp,
                station: fresh.data.station,
              },
              ['name', 'description', 'taxRateBp', 'station'],
            ),
          );
          setCurrent(fresh.data);
          setName({ ...fresh.data.name });
          setDescription({ ...(fresh.data.description ?? {}) });
          setTaxRateBp(String(fresh.data.taxRateBp));
          setStation(fresh.data.station);
          return;
        }
      }
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const saveGroups = async () => {
    if (pending || !current || !canWrite) return;
    setPending(true);
    setError(undefined);
    setSuccess(null);
    setDiffs(null);
    try {
      const { etag } = await apiRequest<{ items: ProductOptionGroupDto[] }>(
        `/products/${current.id}/option-groups`,
        {
          method: 'PUT',
          ifMatch: current.version,
          body: { groupIds: attachedIds },
        },
      );
      if (etag !== null) setCurrent({ ...current, version: etag });
      setSuccess(i18n.t('app.saved'));
      await onSaved();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) {
        const [freshProd, freshGroups] = await Promise.all([
          apiRequest<ProductDto>(`/products/${current.id}`).catch(() => null),
          apiRequest<{ items: ProductOptionGroupDto[] }>(
            `/products/${current.id}/option-groups`,
          ).catch(() => null),
        ]);
        if (freshProd && freshGroups) {
          const remoteIds = freshGroups.data.items.map((g) => g.groupId);
          setDiffs(diffFields({ groupIds: attachedIds }, { groupIds: remoteIds }, ['groupIds']));
          setCurrent(freshProd.data);
          setAttachedIds(remoteIds);
          return;
        }
      }
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const availableGroups = allGroups.filter((g) => !g.archivedAt && !attachedIds.includes(g.id));

  return (
    <div className={`${ui.card} ${ui.stack}`} data-testid="product-editor">
      <div className={ui.row}>
        <h2 className={ui.sectionTitle}>
          {current ? `${i18n.t('action.edit')} · ${current.id}` : i18n.t('menu.newProduct')}
        </h2>
        {current && (
          <span className={ui.badge}>{i18n.t('app.version', { version: current.version })}</span>
        )}
      </div>

      <ErrorBanner error={error} />
      <SuccessBanner message={success} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />

      <form onSubmit={(e) => void submit(e)} className={ui.stack} noValidate>
        {!current && (
          <div className={ui.field}>
            <label htmlFor="prod-id">{i18n.t('menu.productId')}</label>
            <input
              id="prod-id"
              type="text"
              className={ui.input}
              value={slug}
              disabled={!canWrite || pending}
              onChange={(e) => setSlug(e.target.value)}
            />
            <FieldError message={fields.id} />
          </div>
        )}
        <LocalizedInputs
          idPrefix="prod-name"
          labelKey="menu.productName"
          locales={locales}
          value={name}
          onChange={setName}
          disabled={!canWrite || pending}
          error={fields.name}
        />
        <LocalizedInputs
          idPrefix="prod-desc"
          labelKey="menu.productDescription"
          locales={locales}
          value={description}
          onChange={setDescription}
          disabled={!canWrite || pending}
          multiline
          error={fields.description}
        />
        <div className={ui.row}>
          <div className={ui.field}>
            <label htmlFor="prod-tax">{i18n.t('menu.taxRateBp')}</label>
            <input
              id="prod-tax"
              type="text"
              inputMode="numeric"
              className={ui.input}
              value={taxRateBp}
              disabled={!canWrite || pending}
              onChange={(e) => setTaxRateBp(e.target.value)}
            />
            <FieldError message={fields.taxRateBp} />
          </div>
          <div className={ui.field}>
            <label htmlFor="prod-station">{i18n.t('menu.station')}</label>
            <input
              id="prod-station"
              type="text"
              className={ui.input}
              value={station}
              disabled={!canWrite || pending}
              onChange={(e) => setStation(e.target.value)}
            />
            <FieldError message={fields.station} />
          </div>
        </div>
        <div className={ui.inlineActions}>
          {canWrite && (
            <button
              type="submit"
              className={`${ui.button} ${ui.primary}`}
              disabled={pending}
              data-testid="product-save-btn"
            >
              {pending ? i18n.t('action.saving') : i18n.t('action.save')}
            </button>
          )}
          <button type="button" className={ui.button} onClick={onCancel} disabled={pending}>
            {i18n.t('action.close')}
          </button>
        </div>
      </form>

      {current && (
        <div className={ui.stack}>
          <h3 className={ui.sectionTitle}>{i18n.t('menu.attachedGroups')}</h3>
          {attachedIds.length === 0 ? (
            <p className={ui.muted}>{i18n.t('app.empty')}</p>
          ) : (
            <div className={ui.stack}>
              {attachedIds.map((gid, idx) => {
                const group = allGroups.find((g) => g.id === gid);
                const label = group ? localize(group.name, i18n.ui, locales[0] ?? 'tr') : gid;
                return (
                  <div key={gid} className={ui.inlineActions}>
                    <strong>{label}</strong>
                    <span className={ui.muted}>({gid})</span>
                    {canWrite && (
                      <>
                        <button
                          type="button"
                          className={`${ui.button} ${ui.smallBtn}`}
                          disabled={pending || !canMoveUp(idx)}
                          onClick={() => setAttachedIds((list) => moveItem(list, idx, -1))}
                        >
                          {i18n.t('action.moveUp')}
                        </button>
                        <button
                          type="button"
                          className={`${ui.button} ${ui.smallBtn}`}
                          disabled={pending || !canMoveDown(idx, attachedIds.length)}
                          onClick={() => setAttachedIds((list) => moveItem(list, idx, 1))}
                        >
                          {i18n.t('action.moveDown')}
                        </button>
                        <button
                          type="button"
                          className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
                          disabled={pending}
                          onClick={() =>
                            setAttachedIds((list) => list.filter((entry) => entry !== gid))
                          }
                        >
                          {i18n.t('action.delete')}
                        </button>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {canWrite && (
            <div className={ui.inlineActions}>
              <select
                aria-label={i18n.t('menu.addGroup')}
                className={ui.select}
                value={addGroupId}
                disabled={pending || availableGroups.length === 0}
                onChange={(e) => setAddGroupId(e.target.value)}
              >
                <option value="">{i18n.t('menu.addGroup')}</option>
                {availableGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {localize(g.name, i18n.ui, locales[0] ?? 'tr')} ({g.id})
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={`${ui.button} ${ui.smallBtn}`}
                disabled={pending || !addGroupId}
                onClick={() => {
                  if (!addGroupId) return;
                  setAttachedIds((list) => [...list, addGroupId]);
                  setAddGroupId('');
                }}
              >
                {i18n.t('action.add')}
              </button>
              <button
                type="button"
                className={`${ui.button} ${ui.primary} ${ui.smallBtn}`}
                disabled={pending}
                onClick={() => void saveGroups()}
              >
                {i18n.t('menu.saveGroups')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
