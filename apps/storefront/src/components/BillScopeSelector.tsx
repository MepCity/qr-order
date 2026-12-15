'use client';

import { useId } from 'react';
import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';
import type { GuestBillDto } from './guestPayApi';
import type { MessageKey } from '../i18n/messages';
import { splitShareMinor, type BillPayChoice } from './payAmounts';
import b from '@qr/guest-theme/Bill.module.css';
import o from '@qr/guest-theme/Orders.module.css';

export type { BillPayChoice };

/** The pay options with the amounts the bill says can be paid right now. */
export function BillScopeSelector({
  bill,
  choice,
  customInput,
  customError,
  splitPeople,
  splitOpen,
  disabled,
  i18n,
  onChoiceChange,
  onCustomInputChange,
  onCustomBlur,
  onSplitApply,
  onSplitPeopleChange,
  onSplitToggle,
}: {
  readonly bill: GuestBillDto;
  readonly choice: BillPayChoice | null;
  readonly customInput: string;
  readonly customError: MessageKey | null;
  readonly splitPeople: string;
  readonly splitOpen: boolean;
  readonly disabled: boolean;
  readonly i18n: I18n;
  readonly onChoiceChange: (next: BillPayChoice) => void;
  readonly onCustomInputChange: (next: string) => void;
  readonly onCustomBlur: () => void;
  readonly onSplitApply: (minor: number) => void;
  readonly onSplitPeopleChange: (next: string) => void;
  readonly onSplitToggle: () => void;
}) {
  const baseId = useId();
  const { t, money } = i18n;
  const parsedPeople = Number.parseInt(splitPeople, 10);
  const splitMinor =
    Number.isFinite(parsedPeople) && parsedPeople >= 2 ? splitShareMinor(bill, parsedPeople) : null;
  const errorId = `${baseId}-amount-error`;

  return (
    <fieldset className={b.fieldset} disabled={disabled} data-testid="bill-scope-selector">
      <legend className={b.legend}>{upperUi(t('bill.scopeLegend'), i18n.ui)}</legend>

      {bill.ownAvailableMinor > 0 && (
        <label className={b.scopeRow} data-selected={choice === 'own' ? 'true' : undefined}>
          <input
            type="radio"
            name={`${baseId}-scope`}
            value="own"
            checked={choice === 'own'}
            onChange={() => onChoiceChange('own')}
            data-testid="bill-scope-own"
          />
          <span className={b.scopeLabel}>
            {t('bill.scopeOwn', { amount: money(bill.ownAvailableMinor, bill.currency) })}
          </span>
          <span className={b.scopeCheck} aria-hidden="true" />
        </label>
      )}

      {bill.tableAvailableMinor > 0 && (
        <label className={b.scopeRow} data-selected={choice === 'table' ? 'true' : undefined}>
          <input
            type="radio"
            name={`${baseId}-scope`}
            value="table"
            checked={choice === 'table'}
            onChange={() => onChoiceChange('table')}
            data-testid="bill-scope-table"
          />
          <span className={b.scopeLabel}>
            {t('bill.scopeTable', { amount: money(bill.tableAvailableMinor, bill.currency) })}
          </span>
          <span className={b.scopeCheck} aria-hidden="true" />
        </label>
      )}

      {bill.customMaxMinor > 0 && (
        <label className={b.scopeRow} data-selected={choice === 'custom' ? 'true' : undefined}>
          <input
            type="radio"
            name={`${baseId}-scope`}
            value="custom"
            checked={choice === 'custom'}
            onChange={() => onChoiceChange('custom')}
            data-testid="bill-scope-custom"
          />
          <span className={b.scopeLabel}>{t('bill.scopeCustom')}</span>
          <span className={b.scopeCheck} aria-hidden="true" />
        </label>
      )}

      {choice === 'custom' && (
        <div className={b.bandBox} data-testid="bill-custom-box">
          <label className={b.field} htmlFor={`${baseId}-amount`}>
            <span>{t('bill.customAmount')}</span>
            <input
              id={`${baseId}-amount`}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={customInput}
              aria-invalid={customError !== null}
              aria-describedby={`${baseId}-range${customError ? ' ' + errorId : ''}`}
              onChange={(e) => onCustomInputChange(e.target.value)}
              onBlur={onCustomBlur}
              data-testid="bill-custom-input"
            />
          </label>
          <p className={b.hintOnBand} id={`${baseId}-range`} data-testid="bill-custom-range">
            {t('bill.amountRangeHint', {
              min: money(bill.customMinMinor, bill.currency),
              max: money(bill.customMaxMinor, bill.currency),
            })}
          </p>
          {customError && (
            <p className={o.reasonBox} id={errorId} role="alert" data-testid="bill-custom-error">
              {t(customError)}
            </p>
          )}
          <div className={o.actionRow}>
            <button
              type="button"
              className={o.secondaryBtn}
              aria-expanded={splitOpen}
              onClick={onSplitToggle}
              data-testid="bill-split-toggle"
            >
              {upperUi(t('bill.splitToggle'), i18n.ui)}
            </button>
          </div>
          {splitOpen && (
            <div className={b.splitBox} data-testid="bill-split-box">
              <label className={b.field} htmlFor={`${baseId}-people`}>
                <span>{t('bill.splitPeople')}</span>
                <input
                  id={`${baseId}-people`}
                  type="number"
                  min={2}
                  max={50}
                  step={1}
                  value={splitPeople}
                  onChange={(e) => onSplitPeopleChange(e.target.value)}
                  data-testid="bill-split-people"
                />
              </label>
              {splitMinor !== null && (
                <p className={b.hintOnBand} data-testid="bill-split-preview">
                  {t('bill.splitResult', {
                    people: parsedPeople,
                    amount: money(splitMinor, bill.currency),
                  })}
                </p>
              )}
              <div className={o.actionRow}>
                <button
                  type="button"
                  className={o.secondaryBtn}
                  disabled={splitMinor === null}
                  onClick={() => {
                    if (splitMinor !== null) onSplitApply(splitMinor);
                  }}
                  data-testid="bill-split-apply"
                >
                  {upperUi(t('bill.splitApply'), i18n.ui)}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </fieldset>
  );
}
