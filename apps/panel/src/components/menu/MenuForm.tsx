'use client';

import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import { diffFields, type FieldDiff } from '../../lib/etag';
import type { MenuDto } from '../../lib/types';
import { useIdempotencyKey } from '../../lib/use-idempotency-key';
import { ConflictBanner, ErrorBanner } from '../Feedback';
import { SubmitBar, TextField } from '../FormPrimitives';
import ui from '../ui.module.css';

export function MenuForm({
  menu,
  onSaved,
  onCancel,
}: {
  menu?: MenuDto | undefined;
  onSaved: (createdId?: string) => Promise<void>;
  onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [current, setCurrent] = useState<MenuDto | undefined>(menu);
  const [name, setName] = useState(menu?.name ?? '');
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
        await apiRequest<MenuDto>(`/menus/${current.id}`, {
          method: 'PATCH',
          ifMatch: current.version,
          body: { name },
        });
        await onSaved();
      } else {
        const body = { name };
        const { data } = await apiRequest<MenuDto>('/menus', {
          method: 'POST',
          idempotencyKey: idem.keyFor('/menus', body),
          body,
        });
        idem.succeeded();
        await onSaved(data.id);
      }
    } catch (err) {
      idem.failed(err);
      if (err instanceof AdminApiError && err.status === 412 && current) {
        const fresh = await apiRequest<MenuDto>(`/menus/${current.id}`).catch(() => null);
        if (fresh) {
          setDiffs(diffFields({ name }, { name: fresh.data.name }, ['name']));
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
      <ErrorBanner error={error} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />
      <TextField
        id="menu-name"
        label={i18n.t('menu.menuName')}
        value={name}
        disabled={pending}
        error={fields.name}
        onChange={setName}
      />
      <SubmitBar pending={pending} onCancel={onCancel} submitTestId="save-menu-btn" />
    </form>
  );
}
