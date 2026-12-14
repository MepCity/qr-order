'use client';

import type { IsoWeekday } from '@qr/domain';
import { useI18n } from '../../i18n/context';
import { FieldError } from '../Feedback';
import { SelectField } from '../FormPrimitives';
import ui from '../ui.module.css';
import styles from './Settings.module.css';
import type { HoursMode, SettingsDraft } from './settings-draft';

const DAYS: readonly IsoWeekday[] = [1, 2, 3, 4, 5, 6, 7];

export function ServiceHoursEditor({
  draft,
  canWrite,
  pending,
  error,
  onChange,
}: {
  draft: SettingsDraft;
  canWrite: boolean;
  pending: boolean;
  error?: string | undefined;
  onChange: (next: SettingsDraft) => void;
}) {
  const { i18n } = useI18n();
  const disabled = !canWrite || pending;

  return (
    <div className={ui.stack}>
      <SelectField
        id="set-hours-mode"
        label={i18n.t('settings.serviceHours')}
        value={draft.hoursMode}
        disabled={disabled}
        onChange={(val) => onChange({ ...draft, hoursMode: val as HoursMode })}
      >
        <option value="inherit">{i18n.t('settings.inherit')}</option>
        <option value="always">{i18n.t('settings.serviceHoursAlways')}</option>
        <option value="custom">{i18n.t('settings.serviceHoursCustom')}</option>
      </SelectField>

      {draft.hoursMode === 'custom' && (
        <div className={ui.stack}>
          {draft.windows.map((win, idx) => (
            <div key={idx} className={`${styles.windowRow} ${ui.stack}`}>
              <div className={styles.daysRow}>
                {DAYS.map((day) => (
                  <label key={day} className={ui.checkboxRow}>
                    <input
                      type="checkbox"
                      checked={win.days.includes(day)}
                      disabled={disabled}
                      onChange={() => {
                        const nextDays = win.days.includes(day)
                          ? win.days.filter((d) => d !== day)
                          : [...win.days, day];
                        onChange({
                          ...draft,
                          windows: draft.windows.map((w, i) =>
                            i === idx ? { ...w, days: nextDays } : w,
                          ),
                        });
                      }}
                    />
                    <span>{i18n.t(`settings.day.${day}`)}</span>
                  </label>
                ))}
              </div>
              <div className={ui.row}>
                <div className={ui.field}>
                  <label htmlFor={`win-open-${idx}`}>{i18n.t('settings.windowOpen')}</label>
                  <input
                    id={`win-open-${idx}`}
                    type="text"
                    className={ui.input}
                    value={win.open}
                    disabled={disabled}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        windows: draft.windows.map((w, i) =>
                          i === idx ? { ...w, open: e.target.value } : w,
                        ),
                      })
                    }
                  />
                </div>
                <div className={ui.field}>
                  <label htmlFor={`win-close-${idx}`}>{i18n.t('settings.windowClose')}</label>
                  <input
                    id={`win-close-${idx}`}
                    type="text"
                    className={ui.input}
                    value={win.close}
                    disabled={disabled}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        windows: draft.windows.map((w, i) =>
                          i === idx ? { ...w, close: e.target.value } : w,
                        ),
                      })
                    }
                  />
                </div>
                {canWrite && (
                  <button
                    type="button"
                    className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
                    disabled={pending}
                    onClick={() =>
                      onChange({
                        ...draft,
                        windows: draft.windows.filter((_, i) => i !== idx),
                      })
                    }
                  >
                    {i18n.t('action.delete')}
                  </button>
                )}
              </div>
            </div>
          ))}
          {canWrite && (
            <div>
              <button
                type="button"
                className={`${ui.button} ${ui.smallBtn}`}
                disabled={pending}
                onClick={() =>
                  onChange({
                    ...draft,
                    windows: [
                      ...draft.windows,
                      { days: [1, 2, 3, 4, 5, 6, 7], open: '09:00', close: '22:00' },
                    ],
                  })
                }
              >
                {i18n.t('settings.addWindow')}
              </button>
            </div>
          )}
        </div>
      )}
      <FieldError message={error} />
    </div>
  );
}
