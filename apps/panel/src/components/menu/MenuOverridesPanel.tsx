'use client';

import type { Currency } from '@qr/domain';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError } from '../../lib/errors';
import { minorToMajorInput } from '../../lib/money';
import type { MenuChoiceOverrideDto, OptionGroupDto } from '../../lib/types';
import { ErrorBanner, SuccessBanner } from '../Feedback';
import ui from '../ui.module.css';
import { MenuOverrideForm } from './MenuOverrideForm';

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
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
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

  return (
    <div className={`${ui.card} ${ui.stack}`} data-testid="menu-overrides-panel">
      <h3 className={ui.sectionTitle}>{i18n.t('menu.overrides')}</h3>
      <ErrorBanner error={error} />
      <SuccessBanner message={success} />

      {canWrite && (
        <MenuOverrideForm
          menuId={menuId}
          groups={groups}
          overrides={overrides}
          locales={locales}
          currency={currency}
          onSaved={async () => {
            setSuccess(i18n.t('app.saved'));
            await load();
          }}
          onReload={load}
        />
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
                      : `${i18n.money(ov.priceDeltaMinor, currency)} (${minorToMajorInput(ov.priceDeltaMinor, currency)})`}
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
