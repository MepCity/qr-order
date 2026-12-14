'use client';

import { localize } from '@qr/domain';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import { diffFields, type FieldDiff } from '../../lib/etag';
import { fetchAllPages } from '../../lib/pagination';
import type {
  AdminSettingsDto,
  AreaDto,
  BranchDto,
  PointDto,
  SettingsScope,
} from '../../lib/types';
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

const SCOPES: readonly SettingsScope[] = ['tenant', 'branch', 'area', 'point'];

export function SettingsView() {
  const { i18n } = useI18n();
  const { me, hasPermission } = useSession();
  const canWrite = hasPermission('settings.write');

  const [branches, setBranches] = useState<BranchDto[]>([]);
  const [areas, setAreas] = useState<AreaDto[]>([]);
  const [points, setPoints] = useState<PointDto[]>([]);
  const [truncated, setTruncated] = useState(false);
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

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const [bn, ar, pt] = await Promise.all([
          fetchAllPages<BranchDto>('/branches', {}, controller.signal),
          fetchAllPages<AreaDto>('/areas', {}, controller.signal),
          fetchAllPages<PointDto>('/points', {}, controller.signal),
        ]);
        if (controller.signal.aborted) return;
        setBranches(bn.items);
        setAreas(ar.items);
        setPoints(pt.items);
        setTruncated(bn.truncated || ar.truncated || pt.truncated);
      } catch (err) {
        if (!controller.signal.aborted) setError(err);
      }
    })();
    return () => controller.abort();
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
      setError(undefined);
      setLocalError(null);
      setSuccess(null);
      setDiffs(null);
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
