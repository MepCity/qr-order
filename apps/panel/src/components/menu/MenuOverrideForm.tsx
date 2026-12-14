'use client';

import { localize, type Currency } from '@qr/domain';
import { useEffect, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import type { MenuChoiceOverrideDto, OptionChoiceDto, OptionGroupDto } from '../../lib/types';
import { ErrorBanner } from '../Feedback';
import { SelectField, TextField } from '../FormPrimitives';
import ui from '../ui.module.css';
import { buildOverridePayload } from './menu-payloads';

export function MenuOverrideForm({
  menuId,
  groups,
  overrides,
  locales,
  currency,
  onSaved,
  onReload,
}: {
  menuId: string;
  groups: readonly OptionGroupDto[];
  overrides: readonly MenuChoiceOverrideDto[];
  locales: readonly string[];
  currency: Currency;
  onSaved: () => Promise<void>;
  onReload: () => Promise<void>;
}) {
  const { i18n } = useI18n();
  const [groupId, setGroupId] = useState('');
  const [choices, setChoices] = useState<OptionChoiceDto[]>([]);
  const [choiceId, setChoiceId] = useState('');
  const [priceMajor, setPriceMajor] = useState('');
  const [availState, setAvailState] = useState<'default' | 'true' | 'false'>('default');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [localError, setLocalError] = useState<string | null>(null);
  const fields = fieldErrorsOf(error, i18n.t);

  useEffect(() => {
    if (!groupId) {
      setChoices([]);
      setChoiceId('');
      return;
    }
    void (async () => {
      try {
        const { data } = await apiRequest<{ items: OptionChoiceDto[] }>(
          `/option-groups/${groupId}/choices`,
        );
        setChoices([...data.items]);
        setChoiceId(data.items[0]?.id ?? '');
      } catch {
        setChoices([]);
      }
    })();
  }, [groupId]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !groupId || !choiceId) return;
    setError(undefined);
    setLocalError(null);
    const built = buildOverridePayload(priceMajor, availState, currency);
    if (!built.ok) {
      setLocalError(i18n.t(`money.${built.reason}`));
      return;
    }
    const existing = overrides.find((o) => o.groupId === groupId && o.choiceId === choiceId);
    setPending(true);
    try {
      await apiRequest<MenuChoiceOverrideDto>(
        `/menus/${menuId}/choice-overrides/${groupId}/${choiceId}`,
        {
          method: 'PUT',
          ifMatch: existing ? existing.version : 0,
          body: built.payload,
        },
      );
      await onSaved();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) await onReload();
      setError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className={ui.stack}>
      <ErrorBanner error={error} message={localError} />
      <form onSubmit={(e) => void submit(e)} className={ui.row} noValidate>
        <SelectField
          id="ov-group"
          label={i18n.t('menu.overrideGroup')}
          value={groupId}
          disabled={pending}
          onChange={setGroupId}
        >
          <option value="">{i18n.t('action.select')}</option>
          {groups
            .filter((g) => !g.archivedAt)
            .map((g) => (
              <option key={g.id} value={g.id}>
                {localize(g.name, i18n.ui, locales[0] ?? 'tr')} ({g.id})
              </option>
            ))}
        </SelectField>
        <SelectField
          id="ov-choice"
          label={i18n.t('menu.overrideChoice')}
          value={choiceId}
          disabled={pending || choices.length === 0}
          onChange={setChoiceId}
        >
          {choices.map((c) => (
            <option key={c.id} value={c.id}>
              {localize(c.name, i18n.ui, locales[0] ?? 'tr')} ({c.id})
            </option>
          ))}
        </SelectField>
        <TextField
          id="ov-price"
          label={i18n.t('menu.overridePrice')}
          inputMode="decimal"
          value={priceMajor}
          disabled={pending}
          error={fields.priceDeltaMinor}
          onChange={setPriceMajor}
        />
        <SelectField
          id="ov-avail"
          label={i18n.t('menu.overrideAvailable')}
          value={availState}
          disabled={pending}
          onChange={(val) => setAvailState(val as 'default' | 'true' | 'false')}
        >
          <option value="default">{i18n.t('menu.overrideDefault')}</option>
          <option value="true">{i18n.t('menu.available')}</option>
          <option value="false">{i18n.t('menu.unavailable')}</option>
        </SelectField>
        <button
          type="submit"
          className={`${ui.button} ${ui.primary}`}
          disabled={pending || !groupId || !choiceId}
          data-testid="save-override-btn"
        >
          {i18n.t('action.save')}
        </button>
      </form>
    </div>
  );
}
