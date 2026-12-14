'use client';

import {
  PAYMENT_METHODS,
  VISIT_MODES,
  localize,
  type Currency,
  type IsoWeekday,
  type PaymentMethod,
  type VisitMode,
} from '@qr/domain';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import { diffFields, type FieldDiff } from '../../lib/etag';
import type {
  AdminSettingsDto,
  AreaDto,
  BranchDto,
  PageDto,
  PointDto,
  SettingsScope,
} from '../../lib/types';
import { ConflictBanner, ErrorBanner, FieldError, SuccessBanner } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { EffectiveSettingsCard } from './EffectiveSettingsCard';
import styles from './Settings.module.css';
import {
  SETTINGS_DIFF_KEYS,
  documentToDraft,
  draftToDocument,
  type HoursMode,
  type SettingsDraft,
  type SpendMode,
  type TriBool,
} from './settings-draft';

const DAYS: readonly IsoWeekday[] = [1, 2, 3, 4, 5, 6, 7];
const SCOPES: readonly SettingsScope[] = ['tenant', 'branch', 'area', 'point'];

export function SettingsView() {
  const { i18n } = useI18n();
  const { me, hasPermission } = useSession();
  const canWrite = hasPermission('settings.write');

  const [branches, setBranches] = useState<BranchDto[]>([]);
  const [areas, setAreas] = useState<AreaDto[]>([]);
  const [points, setPoints] = useState<PointDto[]>([]);
  const [scope, setScope] = useState<SettingsScope>('tenant');
  const [nodeId, setNodeId] = useState<string>(me.tenant?.id ?? '');

  const [loaded, setLoaded] = useState<AdminSettingsDto | null>(null);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [localError, setLocalError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<readonly FieldDiff[] | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const [bn, ar, pt] = await Promise.all([
          apiRequest<PageDto<BranchDto>>('/branches?limit=100'),
          apiRequest<PageDto<AreaDto>>('/areas?limit=100'),
          apiRequest<PageDto<PointDto>>('/points?limit=100'),
        ]);
        setBranches([...bn.data.items]);
        setAreas([...ar.data.items]);
        setPoints([...pt.data.items]);
      } catch (err) {
        setError(err);
      }
    })();
  }, []);

  const nodeOptions = useMemo(() => {
    if (scope === 'tenant') return me.tenant ? [{ id: me.tenant.id, name: me.tenant.name }] : [];
    if (scope === 'branch') return branches.map((b) => ({ id: b.id, name: b.name }));
    if (scope === 'area') return areas.map((a) => ({ id: a.id, name: a.name }));
    return points.map((p) => {
      const br = branches.find((b) => b.id === p.branchId);
      return { id: p.id, name: localize(p.label, i18n.ui, br?.defaultLocale ?? 'tr') };
    });
  }, [scope, me.tenant, branches, areas, points, i18n.ui]);

  useEffect(() => {
    const first = nodeOptions[0]?.id ?? '';
    if (!nodeOptions.some((o) => o.id === nodeId)) setNodeId(first);
  }, [nodeOptions, nodeId]);

  const currency: Currency = useMemo(() => {
    if (scope === 'branch') return branches.find((b) => b.id === nodeId)?.currency ?? 'TRY';
    if (scope === 'area') {
      const area = areas.find((a) => a.id === nodeId);
      return branches.find((b) => b.id === area?.branchId)?.currency ?? 'TRY';
    }
    if (scope === 'point') {
      const point = points.find((p) => p.id === nodeId);
      return branches.find((b) => b.id === point?.branchId)?.currency ?? 'TRY';
    }
    return branches[0]?.currency ?? 'TRY';
  }, [scope, nodeId, branches, areas, points]);

  const loadSettings = useCallback(async () => {
    if (!nodeId) {
      setLoaded(null);
      setDraft(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(undefined);
    setLocalError(null);
    setSuccess(null);
    setDiffs(null);
    try {
      const { data } = await apiRequest<AdminSettingsDto>(`/settings/${scope}/${nodeId}`);
      setLoaded(data);
      setDraft(documentToDraft(data.document));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [scope, nodeId]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !loaded || !draft) return;
    setError(undefined);
    setLocalError(null);
    setSuccess(null);
    setDiffs(null);

    const built = draftToDocument(draft, currency);
    if (!built.ok) {
      setLocalError(
        built.spendError ? i18n.t(`money.${built.spendError}`) : i18n.t('error.INVALID_REQUEST'),
      );
      return;
    }

    setPending(true);
    try {
      const { data } = await apiRequest<AdminSettingsDto>(`/settings/${scope}/${nodeId}`, {
        method: 'PUT',
        ifMatch: loaded.version,
        body: built.document,
      });
      setLoaded(data);
      setDraft(documentToDraft(data.document));
      setSuccess(i18n.t('app.saved'));
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) {
        const fresh = await apiRequest<AdminSettingsDto>(`/settings/${scope}/${nodeId}`).catch(
          () => null,
        );
        if (fresh) {
          const remoteDraft = documentToDraft(fresh.data.document);
          setDiffs(diffFields(draft, remoteDraft, SETTINGS_DIFF_KEYS));
          setLoaded(fresh.data);
          setDraft(remoteDraft);
          return;
        }
      }
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const fields = fieldErrorsOf(error);

  const toggleMethod = (method: PaymentMethod) => {
    if (!draft) return;
    const exists = draft.paymentMethods.includes(method);
    const next = exists
      ? draft.paymentMethods.filter((m) => m !== method)
      : [...draft.paymentMethods, method];
    setDraft({ ...draft, paymentMethods: next });
  };

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('settings.title')}</h1>

      <section className={`${ui.card} ${ui.row}`}>
        <div className={ui.field}>
          <label htmlFor="settings-scope">{i18n.t('settings.scope')}</label>
          <select
            id="settings-scope"
            className={ui.select}
            value={scope}
            onChange={(e) => setScope(e.target.value as SettingsScope)}
          >
            {SCOPES.map((s) => (
              <option key={s} value={s}>
                {i18n.t(`settings.scope.${s}`)}
              </option>
            ))}
          </select>
        </div>
        <div className={ui.field}>
          <label htmlFor="settings-node">{i18n.t('settings.node')}</label>
          <select
            id="settings-node"
            className={ui.select}
            value={nodeId}
            onChange={(e) => setNodeId(e.target.value)}
            disabled={nodeOptions.length === 0}
          >
            {nodeOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </div>
      </section>

      <ErrorBanner error={error} message={localError} />
      <SuccessBanner message={success} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />

      {loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : !loaded || !draft ? (
        <p className={ui.muted}>{i18n.t('app.empty')}</p>
      ) : (
        <div className={styles.grid}>
          <form onSubmit={(e) => void save(e)} className={`${ui.card} ${ui.stack}`} noValidate>
            <div className={ui.row}>
              <h2 className={ui.sectionTitle}>{i18n.t('settings.documentTitle')}</h2>
              <span className={ui.badge}>{i18n.t('app.version', { version: loaded.version })}</span>
            </div>

            <div className={ui.row}>
              {(
                [
                  ['orderingEnabled', 'settings.orderingEnabled'],
                  ['staffApproval', 'settings.staffApproval'],
                  ['notes', 'settings.notes'],
                  ['callWaiter', 'settings.callWaiter'],
                ] as const
              ).map(([key, labelKey]) => (
                <div className={ui.field} key={key}>
                  <label htmlFor={`set-${key}`}>{i18n.t(labelKey)}</label>
                  <select
                    id={`set-${key}`}
                    className={ui.select}
                    value={draft[key]}
                    disabled={!canWrite || pending}
                    onChange={(e) => setDraft({ ...draft, [key]: e.target.value as TriBool })}
                  >
                    <option value="inherit">{i18n.t('settings.inherit')}</option>
                    <option value="true">{i18n.t('settings.yes')}</option>
                    <option value="false">{i18n.t('settings.no')}</option>
                  </select>
                </div>
              ))}
            </div>

            <div className={ui.row}>
              <div className={ui.field}>
                <label htmlFor="set-spend-mode">{i18n.t('settings.spendLimitMode')}</label>
                <select
                  id="set-spend-mode"
                  className={ui.select}
                  value={draft.spendMode}
                  disabled={!canWrite || pending}
                  onChange={(e) => setDraft({ ...draft, spendMode: e.target.value as SpendMode })}
                >
                  <option value="inherit">{i18n.t('settings.inherit')}</option>
                  <option value="none">{i18n.t('settings.spendLimitNone')}</option>
                  <option value="set">{i18n.t('settings.spendLimitSet')}</option>
                </select>
              </div>
              {draft.spendMode === 'set' && (
                <div className={ui.field}>
                  <label htmlFor="set-spend-major">
                    {i18n.t('settings.spendLimit', { currency })}
                  </label>
                  <input
                    id="set-spend-major"
                    type="text"
                    inputMode="decimal"
                    className={ui.input}
                    value={draft.spendMajor}
                    disabled={!canWrite || pending}
                    onChange={(e) => setDraft({ ...draft, spendMajor: e.target.value })}
                  />
                  <FieldError message={fields['ordering.spendLimitMinor']} />
                </div>
              )}
            </div>

            <div className={ui.row}>
              <div className={ui.field}>
                <label htmlFor="set-visit-mode">{i18n.t('settings.visitMode')}</label>
                <select
                  id="set-visit-mode"
                  className={ui.select}
                  value={draft.visitMode}
                  disabled={!canWrite || pending}
                  onChange={(e) =>
                    setDraft({ ...draft, visitMode: e.target.value as '' | VisitMode })
                  }
                >
                  <option value="">{i18n.t('settings.inherit')}</option>
                  {VISIT_MODES.map((m) => (
                    <option key={m} value={m}>
                      {i18n.t(`settings.visitMode.${m}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className={ui.field}>
                <label htmlFor="set-idle">{i18n.t('settings.idleMinutes')}</label>
                <input
                  id="set-idle"
                  type="text"
                  inputMode="numeric"
                  className={ui.input}
                  value={draft.idleMinutes}
                  placeholder={i18n.t('settings.inherit')}
                  disabled={!canWrite || pending}
                  onChange={(e) => setDraft({ ...draft, idleMinutes: e.target.value })}
                />
                <FieldError message={fields['visit.idleMinutes']} />
              </div>
            </div>

            <fieldset className={ui.stack}>
              <legend>{i18n.t('settings.paymentMethods')}</legend>
              <label className={ui.checkboxRow}>
                <input
                  type="checkbox"
                  checked={draft.paymentCustom}
                  disabled={!canWrite || pending}
                  onChange={(e) => setDraft({ ...draft, paymentCustom: e.target.checked })}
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
                        disabled={!canWrite || pending}
                        onChange={() => toggleMethod(method)}
                      />
                      <span>{i18n.t(`settings.payment.${method}`)}</span>
                    </label>
                  ))}
                </div>
              )}
              <FieldError message={fields['payment.methods']} />
            </fieldset>

            <div className={ui.stack}>
              <div className={ui.field}>
                <label htmlFor="set-hours-mode">{i18n.t('settings.serviceHours')}</label>
                <select
                  id="set-hours-mode"
                  className={ui.select}
                  value={draft.hoursMode}
                  disabled={!canWrite || pending}
                  onChange={(e) => setDraft({ ...draft, hoursMode: e.target.value as HoursMode })}
                >
                  <option value="inherit">{i18n.t('settings.inherit')}</option>
                  <option value="always">{i18n.t('settings.serviceHoursAlways')}</option>
                  <option value="custom">{i18n.t('settings.serviceHoursCustom')}</option>
                </select>
              </div>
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
                              disabled={!canWrite || pending}
                              onChange={() => {
                                const nextDays = win.days.includes(day)
                                  ? win.days.filter((d) => d !== day)
                                  : [...win.days, day];
                                const next = draft.windows.map((w, i) =>
                                  i === idx ? { ...w, days: nextDays } : w,
                                );
                                setDraft({ ...draft, windows: next });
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
                            disabled={!canWrite || pending}
                            onChange={(e) => {
                              const next = draft.windows.map((w, i) =>
                                i === idx ? { ...w, open: e.target.value } : w,
                              );
                              setDraft({ ...draft, windows: next });
                            }}
                          />
                        </div>
                        <div className={ui.field}>
                          <label htmlFor={`win-close-${idx}`}>
                            {i18n.t('settings.windowClose')}
                          </label>
                          <input
                            id={`win-close-${idx}`}
                            type="text"
                            className={ui.input}
                            value={win.close}
                            disabled={!canWrite || pending}
                            onChange={(e) => {
                              const next = draft.windows.map((w, i) =>
                                i === idx ? { ...w, close: e.target.value } : w,
                              );
                              setDraft({ ...draft, windows: next });
                            }}
                          />
                        </div>
                        {canWrite && (
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
                            disabled={pending}
                            onClick={() =>
                              setDraft({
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
                          setDraft({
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
              <FieldError message={fields['ordering.serviceHours']} />
            </div>

            {canWrite && (
              <div className={ui.inlineActions}>
                <button
                  type="submit"
                  className={`${ui.button} ${ui.primary}`}
                  disabled={pending}
                  data-testid="settings-save-btn"
                >
                  {pending ? i18n.t('action.saving') : i18n.t('action.save')}
                </button>
              </div>
            )}
          </form>

          <EffectiveSettingsCard
            effective={loaded.effective}
            effectiveVersion={loaded.effectiveVersion}
            currency={currency}
          />
        </div>
      )}
    </div>
  );
}
