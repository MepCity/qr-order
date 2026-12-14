'use client';

import { localize } from '@qr/domain';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { useActionLock } from '../../lib/action-lock';
import { apiRequest } from '../../lib/client';
import type { VisitDto } from '../../lib/ops-types';
import { fetchAllPages } from '../../lib/pagination';
import type { PointDto } from '../../lib/types';
import { ErrorBanner } from '../Feedback';
import ui from '../ui.module.css';
import styles from './Operations.module.css';

export function OpenVisitForm({
  branchId,
  defaultLocale,
  openPointIds,
  onOpened,
  onCancel,
}: {
  readonly branchId: string;
  readonly defaultLocale: string;
  readonly openPointIds: ReadonlySet<string>;
  readonly onOpened: (visit: VisitDto) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [points, setPoints] = useState<PointDto[]>([]);
  const [pointId, setPointId] = useState('');
  const [mode, setMode] = useState<'STAFF' | 'STAY'>('STAFF');
  const [loading, setLoading] = useState(true);
  const lock = useActionLock();
  const busy = lock.busyId !== null;
  const [error, setError] = useState<unknown>(undefined);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void (async () => {
      try {
        const res = await fetchAllPages<PointDto>('/points', { branchId, archived: 'exclude' });
        if (!active) return;
        setPoints(res.items);
      } catch (err) {
        if (active) setError(err);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [branchId]);

  const available = useMemo(
    () => points.filter((p) => !openPointIds.has(p.id)),
    [points, openPointIds],
  );

  useEffect(() => {
    if (!available.some((p) => p.id === pointId)) {
      setPointId(available[0]?.id ?? '');
    }
  }, [available, pointId]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pointId) return;
    await lock.run('open', async () => {
      setError(undefined);
      try {
        const { data } = await apiRequest<VisitDto>(`/points/${pointId}/visits`, {
          method: 'POST',
          body: { mode },
        });
        await onOpened(data);
      } catch (err) {
        setError(err);
      }
    });
  };

  return (
    <section className={styles.dialogBox} data-testid="open-visit-form">
      <strong>{i18n.t('ops.checks.openNew')}</strong>
      <ErrorBanner error={error} />
      {loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : available.length === 0 ? (
        <p className={ui.muted}>{i18n.t('ops.checks.noEligiblePoints')}</p>
      ) : (
        <form onSubmit={(e) => void submit(e)} className={ui.row}>
          <div className={ui.field}>
            <label htmlFor="open-visit-point">{i18n.t('ops.checks.point')}</label>
            <select
              id="open-visit-point"
              className={ui.select}
              value={pointId}
              disabled={busy}
              onChange={(e) => setPointId(e.target.value)}
              data-testid="open-visit-point"
            >
              {available.map((p) => (
                <option key={p.id} value={p.id}>
                  {localize(p.label, i18n.ui, defaultLocale)} ({i18n.t(`structure.kind.${p.kind}`)})
                </option>
              ))}
            </select>
          </div>
          <div className={ui.field}>
            <label htmlFor="open-visit-mode">{i18n.t('ops.checks.mode')}</label>
            <select
              id="open-visit-mode"
              className={ui.select}
              value={mode}
              disabled={busy}
              onChange={(e) => setMode(e.target.value as 'STAFF' | 'STAY')}
              data-testid="open-visit-mode"
            >
              <option value="STAFF">{i18n.t('settings.visitMode.STAFF')}</option>
              <option value="STAY">{i18n.t('settings.visitMode.STAY')}</option>
            </select>
          </div>
          <div className={ui.inlineActions}>
            <button
              type="submit"
              className={`${ui.button} ${ui.primary} ${styles.touchBtn}`}
              disabled={busy || !pointId}
              data-testid="open-visit-submit"
            >
              {busy ? i18n.t('ops.ticket.working') : i18n.t('ops.checks.openSubmit')}
            </button>
            <button
              type="button"
              className={`${ui.button} ${styles.touchBtn}`}
              disabled={busy}
              onClick={onCancel}
            >
              {i18n.t('action.cancel')}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
