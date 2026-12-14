'use client';

import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import type { FieldDiff } from '../../lib/etag';
import type { AreaDto } from '../../lib/types';
import { useIdempotencyKey } from '../../lib/use-idempotency-key';
import { ConflictBanner, ErrorBanner } from '../Feedback';
import { SubmitBar, TextField } from '../FormPrimitives';
import ui from '../ui.module.css';
import { diffArea } from './structure-payloads';

export function AreaForm({
  branchId,
  area,
  onDone,
  onCancel,
}: {
  branchId: string;
  area?: AreaDto;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [current, setCurrent] = useState<AreaDto | undefined>(area);
  const [name, setName] = useState(area?.name ?? '');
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
        await apiRequest<AreaDto>(`/areas/${current.id}`, {
          method: 'PATCH',
          ifMatch: current.version,
          body: { name },
        });
      } else {
        const body = { branchId, name };
        await apiRequest<AreaDto>('/areas', {
          method: 'POST',
          idempotencyKey: idem.keyFor('/areas', body),
          body,
        });
        idem.succeeded();
      }
      await onDone();
    } catch (err) {
      idem.failed(err);
      if (err instanceof AdminApiError && err.status === 412 && current) {
        const fresh = await apiRequest<AreaDto>(`/areas/${current.id}`).catch(() => null);
        if (fresh) {
          setDiffs(diffArea({ name }, fresh.data));
          setCurrent(fresh.data);
          setName(fresh.data.name);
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
        {current ? i18n.t('action.edit') : i18n.t('structure.newArea')}
      </h2>
      <ErrorBanner error={error} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />
      <TextField
        id="area-name"
        label={i18n.t('structure.name')}
        value={name}
        disabled={pending}
        error={fields.name}
        onChange={setName}
      />
      <SubmitBar pending={pending} onCancel={onCancel} />
    </form>
  );
}
