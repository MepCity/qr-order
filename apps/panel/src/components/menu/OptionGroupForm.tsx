'use client';

import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import type { FieldDiff } from '../../lib/etag';
import type { OptionGroupDto } from '../../lib/types';
import { useIdempotencyKey } from '../../lib/use-idempotency-key';
import { ConflictBanner, ErrorBanner } from '../Feedback';
import { SubmitBar, TextField } from '../FormPrimitives';
import { LocalizedInputs } from '../LocalizedInputs';
import ui from '../ui.module.css';
import { buildOptionGroupPayload, diffOptionGroup } from './menu-payloads';

export function OptionGroupForm({
  group,
  locales,
  onSaved,
  onCancel,
}: {
  group?: OptionGroupDto | undefined;
  locales: readonly string[];
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [current, setCurrent] = useState<OptionGroupDto | undefined>(group);
  const [slug, setSlug] = useState(group?.id ?? '');
  const [name, setName] = useState<Record<string, string>>({ ...(group?.name ?? {}) });
  const [min, setMin] = useState(String(group?.min ?? 0));
  const [max, setMax] = useState(String(group?.max ?? 1));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [diffs, setDiffs] = useState<readonly FieldDiff[] | null>(null);
  const idem = useIdempotencyKey();
  const fields = fieldErrorsOf(error, i18n.t);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(undefined);
    setDiffs(null);
    const payload = buildOptionGroupPayload({ name, min, max });
    try {
      if (current) {
        await apiRequest<OptionGroupDto>(`/option-groups/${current.id}`, {
          method: 'PATCH',
          ifMatch: current.version,
          body: payload,
        });
      } else {
        const body = { ...(slug.trim() ? { id: slug.trim() } : {}), ...payload };
        await apiRequest<OptionGroupDto>('/option-groups', {
          method: 'POST',
          idempotencyKey: idem.keyFor('/option-groups', body),
          body,
        });
        idem.succeeded();
      }
      await onSaved();
    } catch (err) {
      idem.failed(err);
      if (err instanceof AdminApiError && err.status === 412 && current) {
        const fresh = await apiRequest<OptionGroupDto>(`/option-groups/${current.id}`).catch(
          () => null,
        );
        if (fresh) {
          setDiffs(diffOptionGroup(payload, fresh.data));
          setCurrent(fresh.data);
          setName({ ...fresh.data.name });
          setMin(String(fresh.data.min));
          setMax(String(fresh.data.max));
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
      <h2 className={ui.sectionTitle}>
        {current ? i18n.t('action.edit') : i18n.t('menu.newOptionGroup')}
      </h2>
      <ErrorBanner error={error} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />
      {!current && (
        <TextField
          id="grp-id"
          label={i18n.t('menu.productId')}
          value={slug}
          disabled={pending}
          error={fields.id}
          onChange={setSlug}
        />
      )}
      <LocalizedInputs
        idPrefix="grp-name"
        labelKey="menu.productName"
        locales={locales}
        value={name}
        onChange={setName}
        disabled={pending}
        error={fields.name}
      />
      <div className={ui.row}>
        <TextField
          id="grp-min"
          label={i18n.t('menu.minSelect')}
          type="number"
          value={min}
          disabled={pending}
          error={fields.min}
          onChange={setMin}
        />
        <TextField
          id="grp-max"
          label={i18n.t('menu.maxSelect')}
          type="number"
          value={max}
          disabled={pending}
          error={fields.max}
          onChange={setMax}
        />
      </div>
      <SubmitBar pending={pending} onCancel={onCancel} submitTestId="save-option-group-btn" />
    </form>
  );
}
