'use client';

import { localize, type Currency } from '@qr/domain';
import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import type { FieldDiff } from '../../lib/etag';
import { majorToMinor, minorToMajorInput } from '../../lib/money';
import type { MenuItemDto, MenuSectionDto } from '../../lib/types';
import { ConflictBanner, ErrorBanner } from '../Feedback';
import { SelectField, SubmitBar, TextField } from '../FormPrimitives';
import ui from '../ui.module.css';
import { diffMenuItem } from './menu-payloads';

export function MenuItemEditForm({
  menuId,
  item,
  productLabel,
  sections,
  locales,
  currency,
  onSaved,
  onCancel,
}: {
  menuId: string;
  item: MenuItemDto;
  productLabel: string;
  sections: readonly MenuSectionDto[];
  locales: readonly string[];
  currency: Currency;
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [current, setCurrent] = useState<MenuItemDto>(item);
  const [priceMajor, setPriceMajor] = useState(minorToMajorInput(item.priceMinor, currency));
  const [available, setAvailable] = useState(item.available);
  const [sectionId, setSectionId] = useState(item.sectionId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [localError, setLocalError] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<readonly FieldDiff[] | null>(null);
  const fields = fieldErrorsOf(error, i18n.t);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setError(undefined);
    setLocalError(null);
    setDiffs(null);
    const parsed = majorToMinor(priceMajor, currency);
    if (!parsed.ok) {
      setLocalError(i18n.t(`money.${parsed.reason}`));
      return;
    }
    const payload = { priceMinor: parsed.minor, available, sectionId };
    setPending(true);
    try {
      await apiRequest<MenuItemDto>(`/menus/${menuId}/items/${current.productId}`, {
        method: 'PATCH',
        ifMatch: current.version,
        body: payload,
      });
      await onSaved();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) {
        const fresh = await apiRequest<MenuItemDto>(
          `/menus/${menuId}/items/${current.productId}`,
        ).catch(() => null);
        if (fresh) {
          setDiffs(diffMenuItem(payload, fresh.data));
          setCurrent(fresh.data);
          setPriceMajor(minorToMajorInput(fresh.data.priceMinor, currency));
          setAvailable(fresh.data.available);
          setSectionId(fresh.data.sectionId);
          return;
        }
      }
      setError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className={`${ui.card} ${ui.stack}`}
      noValidate
      data-testid="menu-item-edit-form"
    >
      <strong>{productLabel}</strong>
      <ErrorBanner error={error} message={localError} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />
      <div className={ui.row}>
        <TextField
          id="edit-item-price"
          label={i18n.t('menu.price', { currency })}
          inputMode="decimal"
          value={priceMajor}
          disabled={pending}
          error={fields.priceMinor}
          onChange={setPriceMajor}
          testId="edit-item-price-input"
        />
        <SelectField
          id="edit-item-section"
          label={i18n.t('menu.moveSection')}
          value={sectionId}
          disabled={pending}
          onChange={setSectionId}
        >
          {sections
            .filter((s) => !s.archivedAt || s.id === sectionId)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {localize(s.name, i18n.ui, locales[0] ?? 'tr')}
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
      <SubmitBar pending={pending} onCancel={onCancel} submitTestId="save-menu-item-btn" />
    </form>
  );
}
