'use client';

import type { PaymentAccountMode, PaymentProvider } from '@qr/domain';
import { useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import {
  ACCEPTED_PAYMENT_PROVIDERS,
  DEFAULT_PAYMENT_PROVIDER,
  credentialLabelKey,
  providerForm,
  providerLabelKey,
} from '../../lib/payment-helpers';
import { FieldError } from '../Feedback';
import ui from '../ui.module.css';

export interface SavePaymentAccountInput {
  readonly provider: PaymentProvider;
  readonly mode: PaymentAccountMode;
  readonly merchantId: string;
  readonly secret: string;
}

export function PaymentAccountForm({
  busy,
  onSave,
}: {
  readonly busy: boolean;
  readonly onSave: (input: SavePaymentAccountInput) => Promise<void>;
}) {
  const { i18n } = useI18n();
  const [provider, setProvider] = useState<PaymentProvider>(DEFAULT_PAYMENT_PROVIDER);
  const form = providerForm(provider);
  const [mode, setMode] = useState<PaymentAccountMode>(form.modes[0] ?? 'TEST');
  const [merchantId, setMerchantId] = useState('');
  const [formError, setFormError] = useState<string | undefined>(undefined);
  // Secret is kept strictly uncontrolled and cleared synchronously on submit so it never lingers in state or DOM.
  const secretRef = useRef<HTMLInputElement>(null);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const trimmedMerchant = merchantId.trim();
    const rawSecret = secretRef.current?.value ?? '';
    const trimmedSecret = rawSecret.trim();
    if (!trimmedMerchant || !trimmedSecret) {
      setFormError(i18n.t('payAccount.requiredError'));
      return;
    }
    setFormError(undefined);
    if (secretRef.current) secretRef.current.value = '';
    void onSave({
      provider,
      mode,
      merchantId: trimmedMerchant,
      secret: trimmedSecret,
    }).finally(() => {
      if (secretRef.current) secretRef.current.value = '';
    });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className={`${ui.card} ${ui.stack}`}
      noValidate
      data-testid="payment-account-form"
    >
      <h2 className={ui.sectionTitle}>{i18n.t('payAccount.formTitle')}</h2>
      <div className={ui.row}>
        <div className={ui.field}>
          <label htmlFor="pa-provider">{i18n.t('payAccount.field.provider')}</label>
          <select
            id="pa-provider"
            className={ui.select}
            value={provider}
            disabled={busy}
            onChange={(e) => {
              const next = providerForm(e.target.value as PaymentProvider);
              setProvider(next.provider);
              // The first mode the provider has (all offered providers: TEST only).
              setMode(next.modes[0] ?? 'TEST');
            }}
            data-testid="pa-provider-select"
          >
            {ACCEPTED_PAYMENT_PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {i18n.t(providerLabelKey(p))}
              </option>
            ))}
          </select>
        </div>
        <div className={ui.field}>
          <label htmlFor="pa-mode">{i18n.t('payAccount.field.mode')}</label>
          <select
            id="pa-mode"
            className={ui.select}
            value={mode}
            disabled={busy || form.modes.length < 2}
            onChange={(e) => setMode(e.target.value as PaymentAccountMode)}
            data-testid="pa-mode-select"
          >
            {form.modes.map((m) => (
              <option key={m} value={m}>
                {i18n.t(`payAccount.mode.${m}`)}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className={ui.row}>
        <div className={ui.field}>
          <label htmlFor="pa-merchant-id">{i18n.t(credentialLabelKey(form, 'merchantId'))}</label>
          <input
            id="pa-merchant-id"
            type="text"
            autoComplete="off"
            className={ui.input}
            value={merchantId}
            disabled={busy}
            onChange={(e) => setMerchantId(e.target.value)}
            data-testid="pa-merchant-id-input"
          />
        </div>
        <div className={ui.field}>
          <label htmlFor="pa-secret">{i18n.t(credentialLabelKey(form, 'secret'))}</label>
          <input
            ref={secretRef}
            id="pa-secret"
            type="password"
            autoComplete="new-password"
            className={ui.input}
            disabled={busy}
            data-testid="pa-secret-input"
          />
          <span className={ui.muted}>{i18n.t('payAccount.secretHint')}</span>
        </div>
      </div>

      <FieldError message={formError} />

      <div className={ui.inlineActions}>
        <button
          type="submit"
          className={`${ui.button} ${ui.primary}`}
          disabled={busy}
          data-testid="pa-save-btn"
        >
          {busy ? i18n.t('payAccount.saving') : i18n.t('payAccount.saveBtn')}
        </button>
      </div>
    </form>
  );
}
