'use client';

import { useId } from 'react';
import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';
import type { GuestBuyerField, StartPaymentRequest } from './guestPayApi';
import b from '@qr/guest-theme/Bill.module.css';
import o from '@qr/guest-theme/Orders.module.css';

export interface BuyerDraft {
  readonly values: Readonly<Record<GuestBuyerField, string>>;
  readonly consent: boolean;
}

export const EMPTY_BUYER_DRAFT: BuyerDraft = {
  values: {
    name: '',
    surname: '',
    email: '',
    phone: '',
    identityNumber: '',
    address: '',
    city: '',
    country: '',
  },
  consent: false,
};

export type BuyerValidationResult =
  | { readonly ok: true; readonly buyer: StartPaymentRequest['buyer']; readonly consent: boolean }
  | { readonly ok: false; readonly errorKey: 'buyer.requiredError' | 'buyer.emailError' };

const SIMPLE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const FIELD_INPUT_TYPE: Readonly<Record<GuestBuyerField, { type: string; autoComplete: string }>> =
  {
    name: { type: 'text', autoComplete: 'given-name' },
    surname: { type: 'text', autoComplete: 'family-name' },
    email: { type: 'email', autoComplete: 'email' },
    phone: { type: 'tel', autoComplete: 'tel' },
    identityNumber: { type: 'text', autoComplete: 'off' },
    address: { type: 'text', autoComplete: 'street-address' },
    city: { type: 'text', autoComplete: 'address-level2' },
    country: { type: 'text', autoComplete: 'country-name' },
  };

/** Validates required buyer fields and consent; returns trimmed values to send once (never store). */
export function validateBuyerDraft(
  fields: readonly GuestBuyerField[],
  draft: BuyerDraft,
): BuyerValidationResult {
  if (fields.length === 0) return { ok: true, buyer: undefined, consent: false };
  if (!draft.consent) return { ok: false, errorKey: 'buyer.requiredError' };
  const buyer: Partial<Record<GuestBuyerField, string>> = {};
  for (const field of fields) {
    const val = draft.values[field].trim();
    if (!val) return { ok: false, errorKey: 'buyer.requiredError' };
    if (field === 'email' && !SIMPLE_EMAIL.test(val)) {
      return { ok: false, errorKey: 'buyer.emailError' };
    }
    buyer[field] = val;
  }
  return { ok: true, buyer, consent: true };
}

export function BuyerFieldsForm({
  fields,
  draft,
  error,
  disabled,
  i18n,
  onChange,
}: {
  readonly fields: readonly GuestBuyerField[];
  readonly draft: BuyerDraft;
  readonly error: string | null;
  readonly disabled: boolean;
  readonly i18n: I18n;
  readonly onChange: (next: BuyerDraft) => void;
}) {
  const baseId = useId();
  if (fields.length === 0) return null;
  const { t } = i18n;
  const errorId = `${baseId}-buyer-error`;

  return (
    <fieldset className={b.fieldset} data-testid="buyer-fields-form" disabled={disabled}>
      <legend className={b.legend}>{upperUi(t('buyer.sectionTitle'), i18n.ui)}</legend>
      {fields.map((field) => {
        const meta = FIELD_INPUT_TYPE[field];
        return (
          <label key={field} className={b.field} htmlFor={`${baseId}-${field}`}>
            <span>{t(`buyer.${field}`)}</span>
            <input
              id={`${baseId}-${field}`}
              type={meta.type}
              autoComplete={meta.autoComplete}
              required
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              value={draft.values[field]}
              onChange={(e) =>
                onChange({ ...draft, values: { ...draft.values, [field]: e.target.value } })
              }
              data-testid={`buyer-${field}`}
            />
          </label>
        );
      })}
      <label className={b.consentRow} htmlFor={`${baseId}-consent`}>
        <span className={b.consentControl}>
          <input
            id={`${baseId}-consent`}
            type="checkbox"
            checked={draft.consent}
            onChange={(e) => onChange({ ...draft, consent: e.target.checked })}
            data-testid="buyer-consent"
          />
          <span className={b.consentBox} aria-hidden="true" />
        </span>
        <span className={b.consentText}>{t('buyer.consent')}</span>
      </label>
      {error && (
        <p className={o.reasonBox} id={errorId} role="alert" data-testid="buyer-error">
          {error}
        </p>
      )}
    </fieldset>
  );
}
