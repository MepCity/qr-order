'use client';

import {
  PAYMENT_METHODS,
  VISIT_MODES,
  type Currency,
  type PaymentMethod,
  type VisitMode,
} from '@qr/domain';
import type { FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { FieldError } from '../Feedback';
import { SelectField, SubmitBar, TextField } from '../FormPrimitives';
import ui from '../ui.module.css';
import { ServiceHoursEditor } from './ServiceHoursEditor';
import type { SettingsDraft, SpendMode, TriBool } from './settings-draft';

const TRI_FIELDS = [
  ['orderingEnabled', 'settings.orderingEnabled'],
  ['staffApproval', 'settings.staffApproval'],
  ['notes', 'settings.notes'],
  ['callWaiter', 'settings.callWaiter'],
] as const;

export function SettingsForm({
  version,
  draft,
  currency,
  canWrite,
  pending,
  fields,
  onChange,
  onSubmit,
}: {
  version: number;
  draft: SettingsDraft;
  currency: Currency;
  canWrite: boolean;
  pending: boolean;
  fields: Readonly<Record<string, string>>;
  onChange: (next: SettingsDraft) => void;
  onSubmit: (e: FormEvent) => void;
}) {
  const { i18n } = useI18n();
  const disabled = !canWrite || pending;

  const toggleMethod = (method: PaymentMethod) => {
    const exists = draft.paymentMethods.includes(method);
    const next = exists
      ? draft.paymentMethods.filter((m) => m !== method)
      : [...draft.paymentMethods, method];
    onChange({ ...draft, paymentMethods: next });
  };

  return (
    <form onSubmit={onSubmit} className={`${ui.card} ${ui.stack}`} noValidate>
      <div className={ui.row}>
        <h2 className={ui.sectionTitle}>{i18n.t('settings.documentTitle')}</h2>
        <span className={ui.badge}>{i18n.t('app.version', { version })}</span>
      </div>

      <div className={ui.row}>
        {TRI_FIELDS.map(([key, labelKey]) => (
          <SelectField
            key={key}
            id={`set-${key}`}
            label={i18n.t(labelKey)}
            value={draft[key]}
            disabled={disabled}
            onChange={(val) => onChange({ ...draft, [key]: val as TriBool })}
          >
            <option value="inherit">{i18n.t('settings.inherit')}</option>
            <option value="true">{i18n.t('settings.yes')}</option>
            <option value="false">{i18n.t('settings.no')}</option>
          </SelectField>
        ))}
      </div>

      <div className={ui.row}>
        <SelectField
          id="set-spend-mode"
          label={i18n.t('settings.spendLimitMode')}
          value={draft.spendMode}
          disabled={disabled}
          onChange={(val) => onChange({ ...draft, spendMode: val as SpendMode })}
        >
          <option value="inherit">{i18n.t('settings.inherit')}</option>
          <option value="none">{i18n.t('settings.spendLimitNone')}</option>
          <option value="set">{i18n.t('settings.spendLimitSet')}</option>
        </SelectField>
        {draft.spendMode === 'set' && (
          <TextField
            id="set-spend-major"
            label={i18n.t('settings.spendLimit', { currency })}
            value={draft.spendMajor}
            inputMode="decimal"
            disabled={disabled}
            error={fields['ordering.spendLimitMinor']}
            onChange={(val) => onChange({ ...draft, spendMajor: val })}
          />
        )}
      </div>

      <div className={ui.row}>
        <SelectField
          id="set-visit-mode"
          label={i18n.t('settings.visitMode')}
          value={draft.visitMode}
          disabled={disabled}
          onChange={(val) => onChange({ ...draft, visitMode: val as '' | VisitMode })}
        >
          <option value="">{i18n.t('settings.inherit')}</option>
          {VISIT_MODES.map((m) => (
            <option key={m} value={m}>
              {i18n.t(`settings.visitMode.${m}`)}
            </option>
          ))}
        </SelectField>
        <TextField
          id="set-idle"
          label={i18n.t('settings.idleMinutes')}
          value={draft.idleMinutes}
          inputMode="numeric"
          placeholder={i18n.t('settings.inherit')}
          disabled={disabled}
          error={fields['visit.idleMinutes']}
          onChange={(val) => onChange({ ...draft, idleMinutes: val })}
        />
      </div>

      <fieldset className={ui.stack}>
        <legend>{i18n.t('settings.paymentMethods')}</legend>
        <label className={ui.checkboxRow}>
          <input
            type="checkbox"
            checked={draft.paymentCustom}
            disabled={disabled}
            onChange={(e) => onChange({ ...draft, paymentCustom: e.target.checked })}
          />
          <span>{i18n.t('settings.paymentCustom')}</span>
        </label>
        {draft.paymentCustom && (
          <div className={ui.row}>
            {PAYMENT_METHODS.map((method) => (
              <label className={ui.checkboxRow} key={method}>
                <input
                  type="checkbox"
                  checked={draft.paymentMethods.includes(method)}
                  disabled={disabled}
                  onChange={() => toggleMethod(method)}
                />
                <span>{i18n.t(`settings.payment.${method}`)}</span>
              </label>
            ))}
          </div>
        )}
        <FieldError message={fields['payment.methods']} />
      </fieldset>

      <div className={ui.row}>
        <SelectField
          id="set-payment-online"
          label={i18n.t('settings.paymentOnline')}
          value={draft.paymentOnline}
          disabled={disabled}
          onChange={(val) => onChange({ ...draft, paymentOnline: val as TriBool })}
        >
          <option value="inherit">{i18n.t('settings.inherit')}</option>
          <option value="true">{i18n.t('settings.yes')}</option>
          <option value="false">{i18n.t('settings.no')}</option>
        </SelectField>
        <TextField
          id="set-payment-min"
          label={`${i18n.t('settings.paymentMinAmount')} (${currency})`}
          value={draft.paymentMinMajor}
          inputMode="decimal"
          placeholder={i18n.t('settings.inherit')}
          disabled={disabled}
          error={fields['payment.minAmountMinor']}
          onChange={(val) => onChange({ ...draft, paymentMinMajor: val })}
        />
        <TextField
          id="set-payment-timeout"
          label={i18n.t('settings.paymentTimeoutMinutes')}
          value={draft.paymentTimeoutMinutes}
          inputMode="numeric"
          placeholder={i18n.t('settings.inherit')}
          disabled={disabled}
          error={fields['payment.timeoutMinutes']}
          onChange={(val) => onChange({ ...draft, paymentTimeoutMinutes: val })}
        />
      </div>

      <ServiceHoursEditor
        draft={draft}
        canWrite={canWrite}
        pending={pending}
        error={fields['ordering.serviceHours']}
        onChange={onChange}
      />

      {canWrite && <SubmitBar pending={pending} submitTestId="settings-save-btn" />}
    </form>
  );
}
