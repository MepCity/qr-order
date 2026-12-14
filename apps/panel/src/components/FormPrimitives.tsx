'use client';

import type { ReactNode } from 'react';
import { useI18n } from '../i18n/context';
import { FieldError } from './Feedback';
import ui from './ui.module.css';

export type ArchiveFilter = 'exclude' | 'include' | 'only';

export function TextField({
  id,
  label,
  value,
  onChange,
  disabled,
  error,
  type = 'text',
  inputMode,
  placeholder,
  autoComplete,
  required,
  testId,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  error?: string | undefined;
  type?: 'text' | 'email' | 'password' | 'number' | 'search' | 'datetime-local';
  inputMode?: 'text' | 'decimal' | 'numeric';
  placeholder?: string;
  autoComplete?: string;
  required?: boolean;
  testId?: string;
}) {
  const errId = error ? `${id}-err` : undefined;
  return (
    <div className={ui.field}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type={type}
        inputMode={inputMode}
        className={ui.input}
        value={value}
        placeholder={placeholder}
        autoComplete={autoComplete}
        required={required}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={errId}
        onChange={(e) => onChange(e.target.value)}
        data-testid={testId}
      />
      <FieldError id={errId} message={error} />
    </div>
  );
}

export function SelectField({
  id,
  label,
  value,
  onChange,
  disabled,
  error,
  children,
  testId,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  error?: string | undefined;
  children: ReactNode;
  testId?: string;
}) {
  const errId = error ? `${id}-err` : undefined;
  return (
    <div className={ui.field}>
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        className={ui.select}
        value={value}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={errId}
        onChange={(e) => onChange(e.target.value)}
        data-testid={testId}
      >
        {children}
      </select>
      <FieldError id={errId} message={error} />
    </div>
  );
}

export function ArchiveFilterSelect({
  id,
  value,
  onChange,
  compact,
}: {
  id: string;
  value: ArchiveFilter;
  onChange: (value: ArchiveFilter) => void;
  compact?: boolean;
}) {
  const { i18n } = useI18n();
  if (compact) {
    return (
      <select
        id={id}
        aria-label={i18n.t('filter.archived')}
        className={ui.select}
        value={value}
        onChange={(e) => onChange(e.target.value as ArchiveFilter)}
      >
        <option value="exclude">{i18n.t('filter.archived.exclude')}</option>
        <option value="include">{i18n.t('filter.archived.include')}</option>
        <option value="only">{i18n.t('filter.archived.only')}</option>
      </select>
    );
  }
  return (
    <SelectField
      id={id}
      label={i18n.t('filter.archived')}
      value={value}
      onChange={(val) => onChange(val as ArchiveFilter)}
    >
      <option value="exclude">{i18n.t('filter.archived.exclude')}</option>
      <option value="include">{i18n.t('filter.archived.include')}</option>
      <option value="only">{i18n.t('filter.archived.only')}</option>
    </SelectField>
  );
}

export function SubmitBar({
  pending,
  submitLabel,
  pendingLabel,
  cancelLabel,
  onCancel,
  submitTestId,
  disabled,
}: {
  pending: boolean;
  submitLabel?: string;
  pendingLabel?: string;
  cancelLabel?: string;
  onCancel?: (() => void) | undefined;
  submitTestId?: string;
  disabled?: boolean;
}) {
  const { i18n } = useI18n();
  return (
    <div className={ui.inlineActions}>
      <button
        type="submit"
        className={`${ui.button} ${ui.primary}`}
        disabled={pending || disabled}
        data-testid={submitTestId}
      >
        {pending
          ? (pendingLabel ?? i18n.t('action.saving'))
          : (submitLabel ?? i18n.t('action.save'))}
      </button>
      {onCancel && (
        <button type="button" className={ui.button} onClick={onCancel} disabled={pending}>
          {cancelLabel ?? i18n.t('action.cancel')}
        </button>
      )}
    </div>
  );
}
