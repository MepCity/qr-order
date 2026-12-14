'use client';

import { localize, type Currency } from '@qr/domain';
import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { fieldErrorsOf } from '../../lib/errors';
import { majorToMinor } from '../../lib/money';
import type { MenuItemDto, ProductDto } from '../../lib/types';
import { useIdempotencyKey } from '../../lib/use-idempotency-key';
import { ErrorBanner } from '../Feedback';
import { SelectField, SubmitBar, TextField } from '../FormPrimitives';
import ui from '../ui.module.css';

export function MenuItemAddForm({
  menuId,
  sectionId,
  products,
  locales,
  currency,
  onAdded,
  onCancel,
}: {
  menuId: string;
  sectionId: string;
  products: readonly ProductDto[];
  locales: readonly string[];
  currency: Currency;
  onAdded: () => Promise<void>;
  onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [productId, setProductId] = useState('');
  const [priceMajor, setPriceMajor] = useState('');
  const [available, setAvailable] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [localError, setLocalError] = useState<string | null>(null);
  const idem = useIdempotencyKey();
  const fields = fieldErrorsOf(error, i18n.t);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setError(undefined);
    setLocalError(null);
    const parsed = majorToMinor(priceMajor, currency);
    if (!parsed.ok) {
      setLocalError(i18n.t(`money.${parsed.reason}`));
      return;
    }
    setPending(true);
    try {
      const body = { productId, priceMinor: parsed.minor, available };
      await apiRequest<MenuItemDto>(`/menus/${menuId}/sections/${sectionId}/items`, {
        method: 'POST',
        idempotencyKey: idem.keyFor(`/menus/${menuId}/sections/${sectionId}/items`, body),
        body,
      });
      idem.succeeded();
      await onAdded();
    } catch (err) {
      idem.failed(err);
      setError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className={`${ui.card} ${ui.stack}`} noValidate>
      <ErrorBanner error={error} message={localError} />
      <div className={ui.row}>
        <SelectField
          id="add-item-product"
          label={i18n.t('menu.selectProduct')}
          value={productId}
          disabled={pending}
          error={fields.productId}
          onChange={setProductId}
        >
          <option value="">{i18n.t('action.select')}</option>
          {products
            .filter((p) => !p.archivedAt)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {localize(p.name, i18n.ui, locales[0] ?? 'tr')} ({p.id})
              </option>
            ))}
        </SelectField>
        <TextField
          id="add-item-price"
          label={i18n.t('menu.price', { currency })}
          inputMode="decimal"
          value={priceMajor}
          disabled={pending}
          error={fields.priceMinor}
          onChange={setPriceMajor}
        />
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
      <SubmitBar pending={pending} onCancel={onCancel} submitTestId="add-menu-item-save-btn" />
    </form>
  );
}
