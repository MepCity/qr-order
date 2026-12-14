'use client';

import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import type { FieldDiff } from '../../lib/etag';
import type { BrandDto } from '../../lib/types';
import { useIdempotencyKey } from '../../lib/use-idempotency-key';
import { ConflictBanner, ErrorBanner } from '../Feedback';
import { SubmitBar, TextField } from '../FormPrimitives';
import ui from '../ui.module.css';
import { diffBrand } from './structure-payloads';

export function BrandForm({
  brand,
  onDone,
  onCancel,
}: {
  brand?: BrandDto;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [current, setCurrent] = useState<BrandDto | undefined>(brand);
  const [name, setName] = useState(brand?.name ?? '');
  const [theme, setTheme] = useState(brand?.theme ?? 'default');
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
    try {
      if (current) {
        await apiRequest<BrandDto>(`/brands/${current.id}`, {
          method: 'PATCH',
          ifMatch: current.version,
          body: { name, theme },
        });
      } else {
        const body = { name, theme };
        await apiRequest<BrandDto>('/brands', {
          method: 'POST',
          idempotencyKey: idem.keyFor('/brands', body),
          body,
        });
        idem.succeeded();
      }
      await onDone();
    } catch (err) {
      idem.failed(err);
      if (err instanceof AdminApiError && err.status === 412 && current) {
        const fresh = await apiRequest<BrandDto>(`/brands/${current.id}`).catch(() => null);
        if (fresh) {
          setDiffs(diffBrand({ name, theme }, fresh.data));
          setCurrent(fresh.data);
          setName(fresh.data.name);
          setTheme(fresh.data.theme);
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
        {current ? i18n.t('action.edit') : i18n.t('structure.newBrand')}
      </h2>
      <ErrorBanner error={error} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />
      <div className={ui.row}>
        <TextField
          id="brand-name"
          label={i18n.t('structure.name')}
          value={name}
          disabled={pending}
          error={fields.name}
          onChange={setName}
        />
        <TextField
          id="brand-theme"
          label={i18n.t('structure.theme')}
          value={theme}
          disabled={pending}
          error={fields.theme}
          onChange={setTheme}
        />
      </div>
      <SubmitBar pending={pending} onCancel={onCancel} />
    </form>
  );
}
