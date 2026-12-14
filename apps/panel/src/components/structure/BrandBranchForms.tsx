'use client';

import { CURRENCIES, type Currency } from '@qr/domain';
import { useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import { diffFields, type FieldDiff } from '../../lib/etag';
import { createIdempotencyKey } from '../../lib/idempotency';
import type { BranchDto, BrandDto } from '../../lib/types';
import { ConflictBanner, ErrorBanner, FieldError } from '../Feedback';
import ui from '../ui.module.css';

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
  const idemKey = useRef(createIdempotencyKey());

  const fields = fieldErrorsOf(error);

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
        await apiRequest<BrandDto>('/brands', {
          method: 'POST',
          idempotencyKey: idemKey.current,
          body: { name, theme },
        });
        idemKey.current = createIdempotencyKey();
      }
      await onDone();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412 && current) {
        const fresh = await apiRequest<BrandDto>(`/brands/${current.id}`).catch(() => null);
        if (fresh) {
          setDiffs(
            diffFields({ name, theme }, { name: fresh.data.name, theme: fresh.data.theme }, [
              'name',
              'theme',
            ]),
          );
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
        <div className={ui.field}>
          <label htmlFor="brand-name">{i18n.t('structure.name')}</label>
          <input
            id="brand-name"
            type="text"
            className={ui.input}
            value={name}
            disabled={pending}
            onChange={(e) => setName(e.target.value)}
          />
          <FieldError message={fields.name} />
        </div>
        <div className={ui.field}>
          <label htmlFor="brand-theme">{i18n.t('structure.theme')}</label>
          <input
            id="brand-theme"
            type="text"
            className={ui.input}
            value={theme}
            disabled={pending}
            onChange={(e) => setTheme(e.target.value)}
          />
          <FieldError message={fields.theme} />
        </div>
      </div>
      <div className={ui.inlineActions}>
        <button type="submit" className={`${ui.button} ${ui.primary}`} disabled={pending}>
          {pending ? i18n.t('action.saving') : i18n.t('action.save')}
        </button>
        <button type="button" className={ui.button} onClick={onCancel} disabled={pending}>
          {i18n.t('action.cancel')}
        </button>
      </div>
    </form>
  );
}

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
  const idemKey = useRef(createIdempotencyKey());

  const fields = fieldErrorsOf(error);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(undefined);
    setDiffs(null);
    const locales = localesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const payload = { name, currency, timeZone, locales, defaultLocale: defaultLocale.trim() };
    try {
      if (current) {
        await apiRequest<BranchDto>(`/branches/${current.id}`, {
          method: 'PATCH',
          ifMatch: current.version,
          body: payload,
        });
      } else {
        await apiRequest<BranchDto>('/branches', {
          method: 'POST',
          idempotencyKey: idemKey.current,
          body: { brandId, ...payload },
        });
        idemKey.current = createIdempotencyKey();
      }
      await onDone();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412 && current) {
        const fresh = await apiRequest<BranchDto>(`/branches/${current.id}`).catch(() => null);
        if (fresh) {
          setDiffs(
            diffFields(
              payload,
              {
                name: fresh.data.name,
                currency: fresh.data.currency,
                timeZone: fresh.data.timeZone,
                locales: fresh.data.locales,
                defaultLocale: fresh.data.defaultLocale,
              },
              ['name', 'currency', 'timeZone', 'locales', 'defaultLocale'],
            ),
          );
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
        <div className={ui.field}>
          <label htmlFor="branch-name">{i18n.t('structure.name')}</label>
          <input
            id="branch-name"
            type="text"
            className={ui.input}
            value={name}
            disabled={pending}
            onChange={(e) => setName(e.target.value)}
          />
          <FieldError message={fields.name} />
        </div>
        <div className={ui.field}>
          <label htmlFor="branch-currency">{i18n.t('structure.currency')}</label>
          <select
            id="branch-currency"
            className={ui.select}
            value={currency}
            disabled={pending}
            onChange={(e) => setCurrency(e.target.value as Currency)}
          >
            {CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <FieldError message={fields.currency} />
        </div>
        <div className={ui.field}>
          <label htmlFor="branch-tz">{i18n.t('structure.timeZone')}</label>
          <input
            id="branch-tz"
            type="text"
            className={ui.input}
            value={timeZone}
            disabled={pending}
            onChange={(e) => setTimeZone(e.target.value)}
          />
          <FieldError message={fields.timeZone} />
        </div>
      </div>
      <div className={ui.row}>
        <div className={ui.field}>
          <label htmlFor="branch-locales">{i18n.t('structure.locales')}</label>
          <input
            id="branch-locales"
            type="text"
            className={ui.input}
            value={localesText}
            disabled={pending}
            onChange={(e) => setLocalesText(e.target.value)}
          />
          <FieldError message={fields.locales} />
        </div>
        <div className={ui.field}>
          <label htmlFor="branch-default-locale">{i18n.t('structure.defaultLocale')}</label>
          <input
            id="branch-default-locale"
            type="text"
            className={ui.input}
            value={defaultLocale}
            disabled={pending}
            onChange={(e) => setDefaultLocale(e.target.value)}
          />
          <FieldError message={fields.defaultLocale} />
        </div>
      </div>
      <div className={ui.inlineActions}>
        <button type="submit" className={`${ui.button} ${ui.primary}`} disabled={pending}>
          {pending ? i18n.t('action.saving') : i18n.t('action.save')}
        </button>
        <button type="button" className={ui.button} onClick={onCancel} disabled={pending}>
          {i18n.t('action.cancel')}
        </button>
      </div>
    </form>
  );
}
