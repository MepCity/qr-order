'use client';

import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import type { FieldDiff } from '../../lib/etag';
import type { MenuSectionDto } from '../../lib/types';
import { useIdempotencyKey } from '../../lib/use-idempotency-key';
import { ConflictBanner, ErrorBanner } from '../Feedback';
import { SubmitBar, TextField } from '../FormPrimitives';
import { LocalizedInputs } from '../LocalizedInputs';
import ui from '../ui.module.css';
import { diffMenuSection, trimLocalized } from './menu-payloads';

export function MenuSectionForm({
  menuId,
  section,
  locales,
  onSaved,
  onCancel,
}: {
  menuId: string;
  section?: MenuSectionDto | undefined;
  locales: readonly string[];
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [current, setCurrent] = useState<MenuSectionDto | undefined>(section);
  const [slug, setSlug] = useState(section?.id ?? '');
  const [name, setName] = useState<Record<string, string>>({ ...(section?.name ?? {}) });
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
    const cleaned = trimLocalized(name);
    try {
      if (current) {
        await apiRequest<MenuSectionDto>(`/menus/${menuId}/sections/${current.id}`, {
          method: 'PATCH',
          ifMatch: current.version,
          body: { name: cleaned },
        });
      } else {
        const body = { ...(slug.trim() ? { id: slug.trim() } : {}), name: cleaned };
        await apiRequest<MenuSectionDto>(`/menus/${menuId}/sections`, {
          method: 'POST',
          idempotencyKey: idem.keyFor(`/menus/${menuId}/sections`, body),
          body,
        });
        idem.succeeded();
      }
      await onSaved();
    } catch (err) {
      idem.failed(err);
      if (err instanceof AdminApiError && err.status === 412 && current) {
        const fresh = await apiRequest<MenuSectionDto>(
          `/menus/${menuId}/sections/${current.id}`,
        ).catch(() => null);
        if (fresh) {
          setDiffs(diffMenuSection(cleaned, fresh.data));
          setCurrent(fresh.data);
          setName({ ...fresh.data.name });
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
      {!current && (
        <TextField
          id="sec-id"
          label={i18n.t('menu.productId')}
          value={slug}
          disabled={pending}
          error={fields.id}
          onChange={setSlug}
        />
      )}
      <LocalizedInputs
        idPrefix="sec-name"
        labelKey="menu.productName"
        locales={locales}
        value={name}
        onChange={setName}
        disabled={pending}
        error={fields.name}
      />
      <SubmitBar pending={pending} onCancel={onCancel} submitTestId="save-section-btn" />
    </form>
  );
}
