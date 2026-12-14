'use client';

import { SERVICE_POINT_KINDS, type ServicePointKind } from '@qr/domain';
import { useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import { diffFields, type FieldDiff } from '../../lib/etag';
import { createIdempotencyKey } from '../../lib/idempotency';
import type { AreaDto, BranchDto, PointDto } from '../../lib/types';
import { ConflictBanner, ErrorBanner, FieldError } from '../Feedback';
import { LocalizedInputs, cleanLocalized } from '../LocalizedInputs';
import ui from '../ui.module.css';

export function AreaForm({
  branchId,
  area,
  onDone,
  onCancel,
}: {
  branchId: string;
  area?: AreaDto;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [current, setCurrent] = useState<AreaDto | undefined>(area);
  const [name, setName] = useState(area?.name ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [diffs, setDiffs] = useState<readonly FieldDiff[] | null>(null);
  const idemKey = useRef(createIdempotencyKey());
  const fields = fieldErrorsOf(error);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(undefined);
    setDiffs(null);
    try {
      if (current) {
        await apiRequest<AreaDto>(`/areas/${current.id}`, {
          method: 'PATCH',
          ifMatch: current.version,
          body: { name },
        });
      } else {
        await apiRequest<AreaDto>('/areas', {
          method: 'POST',
          idempotencyKey: idemKey.current,
          body: { branchId, name },
        });
        idemKey.current = createIdempotencyKey();
      }
      await onDone();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412 && current) {
        const fresh = await apiRequest<AreaDto>(`/areas/${current.id}`).catch(() => null);
        if (fresh) {
          setDiffs(diffFields({ name }, { name: fresh.data.name }, ['name']));
          setCurrent(fresh.data);
          setName(fresh.data.name);
          return;
        }
      }
      setError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className={`${ui.card} ${ui.stack}`} noValidate>
      <h2 className={ui.sectionTitle}>
        {current ? i18n.t('action.edit') : i18n.t('structure.newArea')}
      </h2>
      <ErrorBanner error={error} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />
      <div className={ui.field}>
        <label htmlFor="area-name">{i18n.t('structure.name')}</label>
        <input
          id="area-name"
          type="text"
          className={ui.input}
          value={name}
          disabled={pending}
          onChange={(e) => setName(e.target.value)}
        />
        <FieldError message={fields.name} />
      </div>
      <div className={ui.inlineActions}>
        <button type="submit" className={`${ui.button} ${ui.primary}`} disabled={pending}>
          {pending ? i18n.t('action.saving') : i18n.t('action.save')}
        </button>
        <button type="button" className={ui.button} onClick={onCancel} disabled={pending}>
          {i18n.t('action.cancel')}
        </button>
      </div>
    </form>
  );
}

export function PointForm({
  branch,
  areas,
  initialAreaId,
  point,
  onDone,
  onCancel,
}: {
  branch: BranchDto;
  areas: readonly AreaDto[];
  initialAreaId?: string | null | undefined;
  point?: PointDto | undefined;
  onDone: (saved: PointDto) => Promise<void> | void;
  onCancel?: (() => void) | undefined;
}) {
  const { i18n } = useI18n();
  const [current, setCurrent] = useState<PointDto | undefined>(point);
  const [areaId, setAreaId] = useState<string>(point?.areaId ?? initialAreaId ?? '');
  const [kind, setKind] = useState<ServicePointKind>(point?.kind ?? 'TABLE');
  const [label, setLabel] = useState<Record<string, string>>({ ...(point?.label ?? {}) });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [diffs, setDiffs] = useState<readonly FieldDiff[] | null>(null);
  const idemKey = useRef(createIdempotencyKey());
  const fields = fieldErrorsOf(error);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(undefined);
    setDiffs(null);
    const cleaned = cleanLocalized(label);
    const payload = { areaId: areaId || null, kind, label: cleaned };
    try {
      const saved = current
        ? (
            await apiRequest<PointDto>(`/points/${current.id}`, {
              method: 'PATCH',
              ifMatch: current.version,
              body: payload,
            })
          ).data
        : (
            await apiRequest<PointDto>('/points', {
              method: 'POST',
              idempotencyKey: idemKey.current,
              body: { branchId: branch.id, ...payload },
            })
          ).data;
      if (!current) idemKey.current = createIdempotencyKey();
      setCurrent(saved);
      await onDone(saved);
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412 && current) {
        const fresh = await apiRequest<PointDto>(`/points/${current.id}`).catch(() => null);
        if (fresh) {
          setDiffs(
            diffFields(
              payload,
              {
                areaId: fresh.data.areaId,
                kind: fresh.data.kind,
                label: fresh.data.label,
              },
              ['areaId', 'kind', 'label'],
            ),
          );
          setCurrent(fresh.data);
          setAreaId(fresh.data.areaId ?? '');
          setKind(fresh.data.kind);
          setLabel({ ...fresh.data.label });
          return;
        }
      }
      setError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className={`${ui.card} ${ui.stack}`} noValidate>
      <h2 className={ui.sectionTitle}>
        {current ? i18n.t('action.edit') : i18n.t('structure.newPoint')}
      </h2>
      <ErrorBanner error={error} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />
      <div className={ui.row}>
        <div className={ui.field}>
          <label htmlFor="point-kind">{i18n.t('structure.kind')}</label>
          <select
            id="point-kind"
            className={ui.select}
            value={kind}
            disabled={pending}
            onChange={(e) => setKind(e.target.value as ServicePointKind)}
          >
            {SERVICE_POINT_KINDS.map((k) => (
              <option key={k} value={k}>
                {i18n.t(`structure.kind.${k}`)}
              </option>
            ))}
          </select>
          <FieldError message={fields.kind} />
        </div>
        <div className={ui.field}>
          <label htmlFor="point-area">{i18n.t('structure.area')}</label>
          <select
            id="point-area"
            className={ui.select}
            value={areaId}
            disabled={pending}
            onChange={(e) => setAreaId(e.target.value)}
          >
            <option value="">{i18n.t('structure.noArea')}</option>
            {areas
              .filter((a) => !a.archivedAt || a.id === areaId)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
          </select>
          <FieldError message={fields.areaId} />
        </div>
      </div>
      <LocalizedInputs
        idPrefix="point-label"
        labelKey="structure.label"
        locales={branch.locales}
        value={label}
        onChange={setLabel}
        disabled={pending}
        error={fields.label}
      />
      <div className={ui.inlineActions}>
        <button type="submit" className={`${ui.button} ${ui.primary}`} disabled={pending}>
          {pending ? i18n.t('action.saving') : i18n.t('action.save')}
        </button>
        {onCancel && (
          <button type="button" className={ui.button} onClick={onCancel} disabled={pending}>
            {i18n.t('action.cancel')}
          </button>
        )}
      </div>
    </form>
  );
}
