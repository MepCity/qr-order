'use client';

import { CURRENCIES, type Currency } from '@qr/domain';
import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import type { FieldDiff } from '../../lib/etag';
import type { BranchDto } from '../../lib/types';
import { useIdempotencyKey } from '../../lib/use-idempotency-key';
import { ConflictBanner, ErrorBanner } from '../Feedback';
import { SelectField, SubmitBar, TextField } from '../FormPrimitives';
import ui from '../ui.module.css';
import { buildBranchPayload, diffBranch } from './structure-payloads';

export function BranchForm({
  brandId,
  branch,
  onDone,
  onCancel,
}: {
  brandId: string;
  branch?: BranchDto;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [current, setCurrent] = useState<BranchDto | undefined>(branch);
  const [name, setName] = useState(branch?.name ?? '');
  const [currency, setCurrency] = useState<Currency>(branch?.currency ?? 'TRY');
  const [timeZone, setTimeZone] = useState(branch?.timeZone ?? 'Europe/Istanbul');
  const [localesText, setLocalesText] = useState((branch?.locales ?? ['tr', 'en']).join(', '));
  const [defaultLocale, setDefaultLocale] = useState(branch?.defaultLocale ?? 'tr');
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
    const payload = buildBranchPayload({ name, currency, timeZone, localesText, defaultLocale });
    try {
      if (current) {
        await apiRequest<BranchDto>(`/branches/${current.id}`, {
          method: 'PATCH',
          ifMatch: current.version,
          body: payload,
        });
      } else {
        const body = { brandId, ...payload };
        await apiRequest<BranchDto>('/branches', {
          method: 'POST',
          idempotencyKey: idem.keyFor('/branches', body),
          body,
        });
        idem.succeeded();
      }
      await onDone();
    } catch (err) {
      idem.failed(err);
      if (err instanceof AdminApiError && err.status === 412 && current) {
        const fresh = await apiRequest<BranchDto>(`/branches/${current.id}`).catch(() => null);
        if (fresh) {
          setDiffs(diffBranch(payload, fresh.data));
          setCurrent(fresh.data);
          setName(fresh.data.name);
          setCurrency(fresh.data.currency);
          setTimeZone(fresh.data.timeZone);
          setLocalesText(fresh.data.locales.join(', '));
          setDefaultLocale(fresh.data.defaultLocale);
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
        {current ? i18n.t('action.edit') : i18n.t('structure.newBranch')}
      </h2>
      <ErrorBanner error={error} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />
      <div className={ui.row}>
        <TextField
          id="branch-name"
          label={i18n.t('structure.name')}
          value={name}
          disabled={pending}
          error={fields.name}
          onChange={setName}
        />
        <SelectField
          id="branch-currency"
          label={i18n.t('structure.currency')}
          value={currency}
          disabled={pending}
          error={fields.currency}
          onChange={(val) => setCurrency(val as Currency)}
        >
          {CURRENCIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </SelectField>
        <TextField
          id="branch-tz"
          label={i18n.t('structure.timeZone')}
          value={timeZone}
          disabled={pending}
          error={fields.timeZone}
          onChange={setTimeZone}
        />
      </div>
      <div className={ui.row}>
        <TextField
          id="branch-locales"
          label={i18n.t('structure.locales')}
          value={localesText}
          disabled={pending}
          error={fields.locales}
          onChange={setLocalesText}
        />
        <TextField
          id="branch-default-locale"
          label={i18n.t('structure.defaultLocale')}
          value={defaultLocale}
          disabled={pending}
          error={fields.defaultLocale}
          onChange={setDefaultLocale}
        />
      </div>
      <SubmitBar pending={pending} onCancel={onCancel} />
    </form>
  );
}
