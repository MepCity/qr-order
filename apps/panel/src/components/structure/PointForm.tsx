'use client';

import { SERVICE_POINT_KINDS, type ServicePointKind } from '@qr/domain';
import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import type { FieldDiff } from '../../lib/etag';
import type { AreaDto, BranchDto, PointDto } from '../../lib/types';
import { useIdempotencyKey } from '../../lib/use-idempotency-key';
import { ConflictBanner, ErrorBanner } from '../Feedback';
import { SelectField, SubmitBar } from '../FormPrimitives';
import { LocalizedInputs, cleanLocalized } from '../LocalizedInputs';
import ui from '../ui.module.css';
import { diffPoint } from './structure-payloads';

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
  const idem = useIdempotencyKey();
  const fields = fieldErrorsOf(error, i18n.t);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(undefined);
    setDiffs(null);
    const payload = { areaId: areaId || null, kind, label: cleanLocalized(label) };
    const createBody = { branchId: branch.id, ...payload };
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
              idempotencyKey: idem.keyFor('/points', createBody),
              body: createBody,
            })
          ).data;
      if (!current) idem.succeeded();
      setCurrent(saved);
      await onDone(saved);
    } catch (err) {
      idem.failed(err);
      if (err instanceof AdminApiError && err.status === 412 && current) {
        const fresh = await apiRequest<PointDto>(`/points/${current.id}`).catch(() => null);
        if (fresh) {
          setDiffs(diffPoint(payload, fresh.data));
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
        <SelectField
          id="point-kind"
          label={i18n.t('structure.kind')}
          value={kind}
          disabled={pending}
          error={fields.kind}
          onChange={(val) => setKind(val as ServicePointKind)}
        >
          {SERVICE_POINT_KINDS.map((k) => (
            <option key={k} value={k}>
              {i18n.t(`structure.kind.${k}`)}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="point-area"
          label={i18n.t('structure.area')}
          value={areaId}
          disabled={pending}
          error={fields.areaId}
          onChange={setAreaId}
        >
          <option value="">{i18n.t('structure.noArea')}</option>
          {areas
            .filter((a) => !a.archivedAt || a.id === areaId)
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
        </SelectField>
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
      <SubmitBar pending={pending} onCancel={onCancel} />
    </form>
  );
}
