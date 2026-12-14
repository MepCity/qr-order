'use client';

import { localize, type Currency } from '@qr/domain';
import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import type { FieldDiff } from '../../lib/etag';
import { minorToMajorInput } from '../../lib/money';
import type { OptionChoiceDto, ProductDto } from '../../lib/types';
import { useIdempotencyKey } from '../../lib/use-idempotency-key';
import { ConflictBanner, ErrorBanner } from '../Feedback';
import { SelectField, SubmitBar, TextField } from '../FormPrimitives';
import { LocalizedInputs } from '../LocalizedInputs';
import ui from '../ui.module.css';
import { buildOptionChoicePayload, diffOptionChoice } from './menu-payloads';

export function OptionChoiceForm({
  groupId,
  choice,
  locales,
  currency,
  products,
  onSaved,
  onCancel,
}: {
  groupId: string;
  choice?: OptionChoiceDto | undefined;
  locales: readonly string[];
  currency: Currency;
  products: readonly ProductDto[];
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [current, setCurrent] = useState<OptionChoiceDto | undefined>(choice);
  const [slug, setSlug] = useState(choice?.id ?? '');
  const [name, setName] = useState<Record<string, string>>({ ...(choice?.name ?? {}) });
  const [deltaMajor, setDeltaMajor] = useState(
    minorToMajorInput(choice?.priceDeltaMinor ?? 0, currency),
  );
  const [productId, setProductId] = useState(choice?.productId ?? '');
  const [available, setAvailable] = useState(choice?.available ?? true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [localError, setLocalError] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<readonly FieldDiff[] | null>(null);
  const idem = useIdempotencyKey();
  const fields = fieldErrorsOf(error, i18n.t);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setError(undefined);
    setLocalError(null);
    setDiffs(null);
    const built = buildOptionChoicePayload({ name, deltaMajor, productId, available }, currency);
    if (!built.ok) {
      setLocalError(i18n.t(`money.${built.reason}`));
      return;
    }
    setPending(true);
    try {
      if (current) {
        await apiRequest<OptionChoiceDto>(`/option-groups/${groupId}/choices/${current.id}`, {
          method: 'PATCH',
          ifMatch: current.version,
          body: built.payload,
        });
      } else {
        const body = { ...(slug.trim() ? { id: slug.trim() } : {}), ...built.payload };
        await apiRequest<OptionChoiceDto>(`/option-groups/${groupId}/choices`, {
          method: 'POST',
          idempotencyKey: idem.keyFor(`/option-groups/${groupId}/choices`, body),
          body,
        });
        idem.succeeded();
      }
      await onSaved();
    } catch (err) {
      idem.failed(err);
      if (err instanceof AdminApiError && err.status === 412 && current) {
        const fresh = await apiRequest<OptionChoiceDto>(
          `/option-groups/${groupId}/choices/${current.id}`,
        ).catch(() => null);
        if (fresh) {
          setDiffs(diffOptionChoice(built.payload, fresh.data));
          setCurrent(fresh.data);
          setName({ ...fresh.data.name });
          setDeltaMajor(minorToMajorInput(fresh.data.priceDeltaMinor, currency));
          setProductId(fresh.data.productId ?? '');
          setAvailable(fresh.data.available);
          return;
        }
      }
      setError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className={`${ui.card} ${ui.stack}`} noValidate>
      <ErrorBanner error={error} message={localError} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />
      {!current && (
        <TextField
          id="choice-id"
          label={i18n.t('menu.productId')}
          value={slug}
          disabled={pending}
          error={fields.id}
          onChange={setSlug}
        />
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
        <TextField
          id="choice-delta"
          label={i18n.t('menu.priceDelta', { currency })}
          inputMode="decimal"
          value={deltaMajor}
          disabled={pending}
          error={fields.priceDeltaMinor}
          onChange={setDeltaMajor}
        />
        <SelectField
          id="choice-product"
          label={i18n.t('menu.componentProduct')}
          value={productId}
          disabled={pending}
          error={fields.productId}
          onChange={setProductId}
        >
          <option value="">{i18n.t('menu.noComponent')}</option>
          {products
            .filter((p) => !p.archivedAt || p.id === productId)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {localize(p.name, i18n.ui, locales[0] ?? 'tr')} ({p.id})
              </option>
            ))}
        </SelectField>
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
      <SubmitBar pending={pending} onCancel={onCancel} submitTestId="save-choice-btn" />
    </form>
  );
}
