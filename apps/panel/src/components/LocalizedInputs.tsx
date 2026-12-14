'use client';

import { isLocale } from '@qr/domain';
import { useState } from 'react';
import { useI18n } from '../i18n/context';
import type { MessageKey } from '../i18n/messages';
import { FieldError } from './Feedback';
import ui from './ui.module.css';

/**
 * Editable map of locale -> text, pre-populated with branch locales and allowing new locale keys.
 */
export function LocalizedInputs({
  idPrefix,
  labelKey,
  locales,
  value,
  onChange,
  disabled,
  multiline = false,
  error,
}: {
  idPrefix: string;
  labelKey: MessageKey;
  locales: readonly string[];
  value: Readonly<Record<string, string>>;
  onChange: (next: Record<string, string>) => void;
  disabled?: boolean | undefined;
  multiline?: boolean | undefined;
  error?: string | undefined;
}) {
  const { i18n } = useI18n();
  const [extraLocale, setExtraLocale] = useState('');
  const allLocales = [...new Set([...locales, ...Object.keys(value)])];
  if (allLocales.length === 0) allLocales.push('tr');

  const updateKey = (locale: string, text: string) => {
    onChange({ ...value, [locale]: text });
  };

  const addLocale = () => {
    const tag = extraLocale.trim();
    if (!isLocale(tag) || allLocales.includes(tag)) return;
    onChange({ ...value, [tag]: '' });
    setExtraLocale('');
  };

  return (
    <div className={ui.stack}>
      <div className={ui.row}>
        {allLocales.map((locale) => {
          const inputId = `${idPrefix}-${locale}`;
          return (
            <div className={ui.field} key={locale}>
              <label htmlFor={inputId}>{i18n.t(labelKey, { locale })}</label>
              {multiline ? (
                <textarea
                  id={inputId}
                  className={ui.textarea}
                  value={value[locale] ?? ''}
                  disabled={disabled}
                  onChange={(e) => updateKey(locale, e.target.value)}
                />
              ) : (
                <input
                  id={inputId}
                  type="text"
                  className={ui.input}
                  value={value[locale] ?? ''}
                  disabled={disabled}
                  onChange={(e) => updateKey(locale, e.target.value)}
                />
              )}
            </div>
          );
        })}
      </div>
      {!disabled && (
        <div className={ui.inlineActions}>
          <input
            type="text"
            aria-label={i18n.t('menu.addLocaleField')}
            placeholder={i18n.t('menu.addLocaleField')}
            value={extraLocale}
            onChange={(e) => setExtraLocale(e.target.value)}
            className={ui.input}
          />
          <button
            type="button"
            className={`${ui.button} ${ui.smallBtn}`}
            onClick={addLocale}
            disabled={!isLocale(extraLocale.trim())}
          >
            {i18n.t('action.add')}
          </button>
        </div>
      )}
      <FieldError message={error} />
    </div>
  );
}

/** Strips empty locale strings before sending localized text to the API. */
export function cleanLocalized(raw: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const trimmed = v.trim();
    if (trimmed) out[k] = trimmed;
  }
  return out;
}
