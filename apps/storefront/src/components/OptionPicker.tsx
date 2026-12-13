'use client';
import { useId } from 'react';
import type { I18n } from '../i18n';
import type { OptionGroup } from '../types';
import { missingGroups, togglePick, type Picks } from './options';
import s from '@qr/guest-theme/Shopping.module.css';

interface Props {
  groups: readonly OptionGroup[];
  picks: Picks;
  onChange: (picks: Picks) => void;
  i18n: I18n;
  disabled: boolean;
  /** Groups whose earlier choice the menu or the server no longer accepts. */
  refused: readonly string[];
  /** Specific choices refused by the server per group, kept unselectable. */
  refusedChoices?: Readonly<Record<string, readonly string[]>>;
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
  i18n,
  disabled,
  refused,
  refusedChoices = {},
  showMissing,
}: Props) {
  const id = useId();
  const { t } = i18n;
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
            ? t('options.requiredOne')
            : t('options.optional')
          : required
            ? t('options.requiredRange', { min: group.min, max: group.max })
            : t('options.optionalUpTo', { max: group.max });
        const groupRefusedChoices = refusedChoices[group.id] ?? [];
        const error = refused.includes(group.id)
          ? t('options.refused')
          : showMissing && missing.has(group.id)
            ? t('options.missing')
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
              <span lang={i18n.locale}>{group.name}</span>
              {required && (
                <span className={s.required} aria-hidden="true">
                  *
                </span>
              )}
              <span className={s.rule}>{rule}</span>
            </legend>
            {!single && (
              <p className={s.count} id={countId}>
                {t('options.selected', { count: chosen.length, max: group.max })}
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
                <span className={s.choiceName}>{t('options.none')}</span>
              </label>
            )}
            {group.choices.map((choice) => {
              const checked = chosen.includes(choice.id);
              const unavailable = !choice.available || groupRefusedChoices.includes(choice.id);
              return (
                <label
                  key={choice.id}
                  className={s.choice}
                  data-testid={'choice-' + group.id + '-' + choice.id}
                  data-unavailable={unavailable ? '' : undefined}
                >
                  <input
                    type={single ? 'radio' : 'checkbox'}
                    name={name}
                    value={choice.id}
                    checked={checked}
                    required={single && required}
                    aria-invalid={!single && error ? true : undefined}
                    disabled={unavailable || (full && !checked)}
                    onChange={(e) =>
                      onChange(
                        togglePick(
                          picks,
                          group,
                          choice.id,
                          e.currentTarget.checked,
                          groupRefusedChoices,
                        ),
                      )
                    }
                  />
                  <span className={s.choiceName}>
                    <span lang={i18n.locale}>{choice.name}</span>
                    {unavailable && (
                      <small>
                        {' · '}
                        {t('options.notAvailable')}
                      </small>
                    )}
                  </span>
                  {choice.priceDeltaMinor > 0 && (
                    <span className={s.delta}>+{i18n.money(choice.priceDeltaMinor)}</span>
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
