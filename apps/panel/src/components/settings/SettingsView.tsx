'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import { diffFields, type FieldDiff } from '../../lib/etag';
import type { AdminSettingsDto, SettingsScope } from '../../lib/types';
import { ConflictBanner, ErrorBanner, SuccessBanner, TruncatedNotice } from '../Feedback';
import { SelectField } from '../FormPrimitives';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { EffectiveSettingsCard } from './EffectiveSettingsCard';
import styles from './Settings.module.css';
import { SettingsForm } from './SettingsForm';
import {
  SETTINGS_DIFF_KEYS,
  documentToDraft,
  draftToDocument,
  resolveScopeCurrency,
  type SettingsDraft,
} from './settings-draft';
import { EMPTY_HIERARCHY, loadSettingsHierarchy, settingsNodeOptions } from './settings-hierarchy';

const SCOPES: readonly SettingsScope[] = ['tenant', 'branch', 'area', 'point'];

export function SettingsView() {
  const { i18n } = useI18n();
  const { me, hasPermission } = useSession();
  const canWrite = hasPermission('settings.write');

  const [hierarchy, setHierarchy] = useState(EMPTY_HIERARCHY);
  const { branches, areas, points, truncated } = hierarchy;
  const [scope, setScope] = useState<SettingsScope>('tenant');
  const [nodeId, setNodeId] = useState<string>(me.tenant?.id ?? '');

  const [loaded, setLoaded] = useState<AdminSettingsDto | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [localError, setLocalError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<readonly FieldDiff[] | null>(null);
  const clearFeedback = () => {
    setError(undefined);
    setLocalError(null);
    setSuccess(null);
    setDiffs(null);
  };

  useEffect(() => {
    const controller = new AbortController();
    void loadSettingsHierarchy(controller.signal)
      .then((h) => {
        if (!controller.signal.aborted) setHierarchy(h);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err);
      });
    return () => controller.abort();
  }, []);

  const nodeOptions = useMemo(
    () => settingsNodeOptions(scope, me.tenant, hierarchy, i18n.ui),
    [scope, me.tenant, hierarchy, i18n.ui],
  );

  useEffect(() => {
    const first = nodeOptions[0]?.id ?? '';
    if (!nodeOptions.some((o) => o.id === nodeId)) setNodeId(first);
  }, [nodeOptions, nodeId]);

  const currency = useMemo(
    () => resolveScopeCurrency(scope, nodeId, branches, areas, points),
    [scope, nodeId, branches, areas, points],
  );
  const currencyRef = useRef(currency);
  currencyRef.current = currency;
  const currentKey = nodeId ? `${scope}:${nodeId}` : null;

  const loadSettings = useCallback(
    async (signal: AbortSignal) => {
      if (!nodeId) {
        setLoaded(null);
        setLoadedKey(null);
        setDraft(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      clearFeedback();
      try {
        const { data } = await apiRequest<AdminSettingsDto>(`/settings/${scope}/${nodeId}`, {
          signal,
        });
        if (signal.aborted) return;
        setLoaded(data);
        setLoadedKey(`${scope}:${nodeId}`);
        setDraft(documentToDraft(data.document, currencyRef.current));
      } catch (err) {
        if (!signal.aborted) setError(err);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    [scope, nodeId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadSettings(controller.signal);
    return () => controller.abort();
  }, [loadSettings]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !loaded || !draft) return;
    clearFeedback();

    const built = draftToDocument(draft, currency);
    if (!built.ok) {
      const moneyErr = built.spendError ?? built.paymentMinError;
      setLocalError(
        moneyErr
          ? i18n.t(`money.${moneyErr}`)
          : built.paymentTimeoutError
            ? i18n.t('settings.paymentTimeoutHint')
            : i18n.t('error.INVALID_REQUEST'),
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
      setDraft(documentToDraft(data.document, currency));
      setSuccess(i18n.t('app.saved'));
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) {
        const fresh = await apiRequest<AdminSettingsDto>(`/settings/${scope}/${nodeId}`).catch(
          () => null,
        );
        if (fresh) {
          const remoteDraft = documentToDraft(fresh.data.document, currency);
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

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('settings.title')}</h1>

      <section className={`${ui.card} ${ui.row}`}>
        <SelectField
          id="settings-scope"
          label={i18n.t('settings.scope')}
          value={scope}
          onChange={(val) => setScope(val as SettingsScope)}
        >
          {SCOPES.map((s) => (
            <option key={s} value={s}>
              {i18n.t(`settings.scope.${s}`)}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="settings-node"
          label={i18n.t('settings.node')}
          value={nodeId}
          disabled={nodeOptions.length === 0}
          onChange={setNodeId}
        >
          {nodeOptions.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </SelectField>
      </section>

      <ErrorBanner error={error} message={localError} />
      <TruncatedNotice truncated={truncated} />
      <SuccessBanner message={success} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />

      {loading || (currentKey !== null && loadedKey !== currentKey) ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : !loaded || !draft ? (
        <p className={ui.muted}>{i18n.t('app.empty')}</p>
      ) : (
        <div className={styles.grid}>
          <SettingsForm
            version={loaded.version}
            draft={draft}
            currency={currency}
            canWrite={canWrite}
            pending={pending}
            fields={fieldErrorsOf(error, i18n.t)}
            onChange={setDraft}
            onSubmit={(e) => void save(e)}
          />
          <EffectiveSettingsCard
            document={loaded.document}
            effective={loaded.effective}
            effectiveVersion={loaded.effectiveVersion}
            currency={currency}
          />
        </div>
      )}
    </div>
  );
}
