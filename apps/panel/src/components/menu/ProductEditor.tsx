'use client';

import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import type { FieldDiff } from '../../lib/etag';
import type { OptionGroupDto, ProductDto } from '../../lib/types';
import { useIdempotencyKey } from '../../lib/use-idempotency-key';
import { ConflictBanner, ErrorBanner, SuccessBanner } from '../Feedback';
import { SubmitBar, TextField } from '../FormPrimitives';
import { LocalizedInputs } from '../LocalizedInputs';
import ui from '../ui.module.css';
import { ProductOptionGroupsEditor } from './ProductOptionGroupsEditor';
import { buildProductPayload, diffProduct } from './menu-payloads';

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
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<readonly FieldDiff[] | null>(null);
  const idem = useIdempotencyKey();
  const fields = fieldErrorsOf(error, i18n.t);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !canWrite) return;
    setPending(true);
    setError(undefined);
    setSuccess(null);
    setDiffs(null);
    const payload = buildProductPayload({ name, description, taxRateBp, station });
    try {
      if (current) {
        const { data } = await apiRequest<ProductDto>(`/products/${current.id}`, {
          method: 'PATCH',
          ifMatch: current.version,
          body: payload,
        });
        setCurrent(data);
      } else {
        const body = { ...(slug.trim() ? { id: slug.trim() } : {}), ...payload };
        const { data } = await apiRequest<ProductDto>('/products', {
          method: 'POST',
          idempotencyKey: idem.keyFor('/products', body),
          body,
        });
        idem.succeeded();
        setCurrent(data);
      }
      setSuccess(i18n.t('app.saved'));
      await onSaved();
    } catch (err) {
      idem.failed(err);
      if (err instanceof AdminApiError && err.status === 412 && current) {
        const fresh = await apiRequest<ProductDto>(`/products/${current.id}`).catch(() => null);
        if (fresh) {
          setDiffs(diffProduct(payload, fresh.data));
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

  return (
    <div className={`${ui.card} ${ui.stack}`} data-testid="product-editor">
      <div className={ui.row}>
        <h2 className={current ? ui.sectionTitleData : ui.sectionTitle}>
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
          <TextField
            id="prod-id"
            label={i18n.t('menu.productId')}
            value={slug}
            disabled={!canWrite || pending}
            error={fields.id}
            onChange={setSlug}
          />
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
          <TextField
            id="prod-tax"
            label={i18n.t('menu.taxRateBp')}
            inputMode="numeric"
            value={taxRateBp}
            disabled={!canWrite || pending}
            error={fields.taxRateBp}
            onChange={setTaxRateBp}
          />
          <TextField
            id="prod-station"
            label={i18n.t('menu.station')}
            value={station}
            disabled={!canWrite || pending}
            error={fields.station}
            onChange={setStation}
          />
        </div>
        {canWrite ? (
          <SubmitBar
            pending={pending}
            cancelLabel={i18n.t('action.close')}
            onCancel={onCancel}
            submitTestId="product-save-btn"
          />
        ) : (
          <div className={ui.inlineActions}>
            <button type="button" className={ui.button} onClick={onCancel}>
              {i18n.t('action.close')}
            </button>
          </div>
        )}
      </form>

      {current && (
        <ProductOptionGroupsEditor
          product={current}
          locales={locales}
          allGroups={allGroups}
          canWrite={canWrite}
          pending={pending}
          onVersionUpdate={setCurrent}
          onSuccess={setSuccess}
          onConflict={setDiffs}
          onError={setError}
          onPendingChange={setPending}
          onSaved={onSaved}
        />
      )}
    </div>
  );
}
