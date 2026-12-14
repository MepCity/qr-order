'use client';

import { localize, type Currency } from '@qr/domain';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import { majorToMinor, minorToMajorInput } from '../../lib/money';
import type { MenuChoiceOverrideDto, OptionChoiceDto, OptionGroupDto } from '../../lib/types';
import { ErrorBanner, FieldError, SuccessBanner } from '../Feedback';
import ui from '../ui.module.css';

export function MenuOverridesPanel({
  menuId,
  groups,
  locales,
  currency,
  canWrite,
}: {
  menuId: string;
  groups: readonly OptionGroupDto[];
  locales: readonly string[];
  currency: Currency;
  canWrite: boolean;
}) {
  const { i18n } = useI18n();
  const [overrides, setOverrides] = useState<MenuChoiceOverrideDto[]>([]);
  const [groupId, setGroupId] = useState('');
  const [choices, setChoices] = useState<OptionChoiceDto[]>([]);
  const [choiceId, setChoiceId] = useState('');
  const [priceMajor, setPriceMajor] = useState('');
  const [availState, setAvailState] = useState<'default' | 'true' | 'false'>('default');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [localError, setLocalError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const { data } = await apiRequest<{ items: MenuChoiceOverrideDto[] }>(
        `/menus/${menuId}/choice-overrides`,
      );
      setOverrides([...data.items]);
    } catch (err) {
      setError(err);
    }
  }, [menuId]);

  useEffect(() => {
    void load();
  }, [load]);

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

  const saveOverride = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !canWrite || !groupId || !choiceId) return;
    setError(undefined);
    setLocalError(null);
    setSuccess(null);

    let priceDeltaMinor: number | null = null;
    if (priceMajor.trim() !== '') {
      const parsed = majorToMinor(priceMajor, currency, { allowZero: true });
      if (!parsed.ok) {
        setLocalError(i18n.t(`money.${parsed.reason}`));
        return;
      }
      priceDeltaMinor = parsed.minor;
    }
    const available = availState === 'default' ? null : availState === 'true';
    const existing = overrides.find((o) => o.groupId === groupId && o.choiceId === choiceId);
    const version = existing ? existing.version : 0;

    setPending(true);
    try {
      await apiRequest<MenuChoiceOverrideDto>(
        `/menus/${menuId}/choice-overrides/${groupId}/${choiceId}`,
        {
          method: 'PUT',
          ifMatch: version,
          body: { priceDeltaMinor, available },
        },
      );
      setSuccess(i18n.t('app.saved'));
      await load();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) {
        await load();
      }
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const removeOverride = async (ov: MenuChoiceOverrideDto) => {
    if (pending || !canWrite) return;
    setPending(true);
    setError(undefined);
    setSuccess(null);
    try {
      await apiRequest<void>(`/menus/${menuId}/choice-overrides/${ov.groupId}/${ov.choiceId}`, {
        method: 'DELETE',
        ifMatch: ov.version,
      });
      await load();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) await load();
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const fields = fieldErrorsOf(error);

  return (
    <div className={`${ui.card} ${ui.stack}`}>
      <h3 className={ui.sectionTitle}>{i18n.t('menu.overrides')}</h3>
      <ErrorBanner error={error} message={localError} />
      <SuccessBanner message={success} />

      {canWrite && (
        <form onSubmit={(e) => void saveOverride(e)} className={ui.row} noValidate>
          <div className={ui.field}>
            <label htmlFor="ov-group">{i18n.t('menu.overrideGroup')}</label>
            <select
              id="ov-group"
              className={ui.select}
              value={groupId}
              disabled={pending}
              onChange={(e) => setGroupId(e.target.value)}
            >
              <option value="">{i18n.t('action.select')}</option>
              {groups
                .filter((g) => !g.archivedAt)
                .map((g) => (
                  <option key={g.id} value={g.id}>
                    {localize(g.name, i18n.ui, locales[0] ?? 'tr')} ({g.id})
                  </option>
                ))}
            </select>
          </div>
          <div className={ui.field}>
            <label htmlFor="ov-choice">{i18n.t('menu.overrideChoice')}</label>
            <select
              id="ov-choice"
              className={ui.select}
              value={choiceId}
              disabled={pending || choices.length === 0}
              onChange={(e) => setChoiceId(e.target.value)}
            >
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {localize(c.name, i18n.ui, locales[0] ?? 'tr')} ({c.id})
                </option>
              ))}
            </select>
          </div>
          <div className={ui.field}>
            <label htmlFor="ov-price">{i18n.t('menu.overridePrice')}</label>
            <input
              id="ov-price"
              type="text"
              inputMode="decimal"
              className={ui.input}
              value={priceMajor}
              disabled={pending}
              onChange={(e) => setPriceMajor(e.target.value)}
            />
            <FieldError message={fields.priceDeltaMinor} />
          </div>
          <div className={ui.field}>
            <label htmlFor="ov-avail">{i18n.t('menu.overrideAvailable')}</label>
            <select
              id="ov-avail"
              className={ui.select}
              value={availState}
              disabled={pending}
              onChange={(e) => setAvailState(e.target.value as 'default' | 'true' | 'false')}
            >
              <option value="default">{i18n.t('menu.overrideDefault')}</option>
              <option value="true">{i18n.t('menu.available')}</option>
              <option value="false">{i18n.t('menu.unavailable')}</option>
            </select>
          </div>
          <button
            type="submit"
            className={`${ui.button} ${ui.primary}`}
            disabled={pending || !groupId || !choiceId}
          >
            {i18n.t('action.save')}
          </button>
        </form>
      )}

      {overrides.length === 0 ? (
        <p className={ui.muted}>{i18n.t('app.empty')}</p>
      ) : (
        <div className={ui.tableWrap}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>{i18n.t('menu.overrideGroup')}</th>
                <th>{i18n.t('menu.overrideChoice')}</th>
                <th>{i18n.t('menu.priceDelta', { currency })}</th>
                <th>{i18n.t('qr.state')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {overrides.map((ov) => (
                <tr key={`${ov.groupId}:${ov.choiceId}`}>
                  <td>{ov.groupId}</td>
                  <td>{ov.choiceId}</td>
                  <td>
                    {ov.priceDeltaMinor === null
                      ? '—'
                      : `${i18n.money(ov.priceDeltaMinor, currency)} (${minorToMajorInput(ov.priceDeltaMinor)})`}
                  </td>
                  <td>
                    {ov.available === null
                      ? '—'
                      : ov.available
                        ? i18n.t('menu.available')
                        : i18n.t('menu.unavailable')}
                  </td>
                  <td>
                    {canWrite && (
                      <button
                        type="button"
                        className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
                        disabled={pending}
                        onClick={() => void removeOverride(ov)}
                      >
                        {i18n.t('action.delete')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
