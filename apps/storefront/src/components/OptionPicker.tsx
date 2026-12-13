'use client';
import { useId } from 'react';
import type { Lang, OptionGroup } from '../types';
import { formatPrice, localName } from './formatting';
import { missingGroups, togglePick, type Picks } from './options';
import s from '@qr/guest-theme/Shopping.module.css';

interface Props {
  groups: readonly OptionGroup[];
  picks: Picks;
  onChange: (picks: Picks) => void;
  lang: Lang;
  disabled: boolean;
  /** Groups whose earlier choice the menu or the server no longer accepts. */
  refused: readonly string[];
  /** The guest tried to add with a required group still empty: those groups say so. */
  showMissing: boolean;
}

/**
 * The option groups of the product dialog: a radio group for a single choice (with "None" when
 * the group is optional, so a choice can be taken back), checkboxes up to the maximum otherwise.
 * Choices that are not on sale stay visible but cannot be chosen.
 */
export default function OptionPicker({
  groups,
  picks,
  onChange,
  lang,
  disabled,
  refused,
  showMissing,
}: Props) {
  const id = useId();
  const t = (tr: string, en: string) => (lang === 'tr' ? tr : en);
  const missing = new Set(missingGroups(groups, picks).map((g) => g.id));
  return (
    <div className={s.options} data-testid="option-groups">
      {groups.map((group, g) => {
        const chosen = picks[group.id] ?? [];
        const single = group.max === 1;
        const required = group.min > 0;
        const full = !single && chosen.length >= group.max;
        const rule = single
          ? required
            ? t('Zorunlu, 1 seçin', 'Required, choose 1')
            : t('İsteğe bağlı', 'Optional')
          : required
            ? t(
                'Zorunlu, en az ' + group.min + ', en fazla ' + group.max,
                'Required, at least ' + group.min + ', up to ' + group.max,
              )
            : t('İsteğe bağlı, en fazla ' + group.max, 'Optional, up to ' + group.max);
        const error =
          // Until the guest touches the group again (picksFrom leaves it out).
          refused.includes(group.id) && picks[group.id] === undefined
            ? t(
                'Önceki seçiminiz artık geçerli değil. Yeniden seçin.',
                'Your earlier choice is no longer available. Choose again.',
              )
            : showMissing && missing.has(group.id)
              ? t('Sepete eklemek için seçim yapın.', 'Make a choice to add this to your bag.')
              : undefined;
        const countId = id + '-count-' + g;
        const errorId = id + '-error-' + g;
        const described = [single ? '' : countId, error ? errorId : ''].filter(Boolean).join(' ');
        const name = 'option-' + id + '-' + group.id;
        return (
          <fieldset
            key={group.id}
            className={s.optionGroup}
            data-testid={'group-' + group.id}
            data-missing={missing.has(group.id) || undefined}
            // A single choice is a radio group, which carries required and invalid itself.
            role={single ? 'radiogroup' : undefined}
            aria-required={single && required ? true : undefined}
            aria-invalid={single && error ? true : undefined}
            aria-describedby={described || undefined}
            disabled={disabled}
          >
            {/* The rule is part of the legend, so it is read with the group's name everywhere. */}
            <legend>
              {localName(group, lang)}
              {required && (
                <span className={s.required} aria-hidden="true">
                  *
                </span>
              )}
              <span className={s.rule}>{rule}</span>
            </legend>
            {!single && (
              <p className={s.count} id={countId}>
                {t(
                  chosen.length + '/' + group.max + ' seçildi',
                  chosen.length + '/' + group.max + ' selected',
                )}
              </p>
            )}
            {error && (
              <p className={s.optionError} id={errorId}>
                {error}
              </p>
            )}
            {single && !required && (
              <label className={s.choice} data-testid={'choice-' + group.id + '-none'}>
                <input
                  type="radio"
                  name={name}
                  checked={chosen.length === 0}
                  onChange={() => onChange(togglePick(picks, group, null, true))}
                />
                <span className={s.choiceName}>{t('Yok', 'None')}</span>
              </label>
            )}
            {group.choices.map((choice) => {
              const checked = chosen.includes(choice.id);
              return (
                <label
                  key={choice.id}
                  className={s.choice}
                  data-testid={'choice-' + group.id + '-' + choice.id}
                  data-unavailable={choice.available ? undefined : ''}
                >
                  <input
                    type={single ? 'radio' : 'checkbox'}
                    name={name}
                    value={choice.id}
                    checked={checked}
                    required={single && required}
                    aria-invalid={!single && error ? true : undefined}
                    disabled={!choice.available || (full && !checked)}
                    onChange={(e) =>
                      onChange(togglePick(picks, group, choice.id, e.currentTarget.checked))
                    }
                  />
                  <span className={s.choiceName}>
                    {localName(choice, lang)}
                    {!choice.available && (
                      <small>
                        {' · '}
                        {t('Şu an yok', 'Not available')}
                      </small>
                    )}
                  </span>
                  {choice.priceDeltaMinor > 0 && (
                    <span className={s.delta}>+{formatPrice(choice.priceDeltaMinor, lang)}</span>
                  )}
                </label>
              );
            })}
          </fieldset>
        );
      })}
    </div>
  );
}
