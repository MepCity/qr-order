'use client';

import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError } from '../../lib/errors';
import type { StationDto, StationListDto, StationRouteDto } from '../../lib/ops-types';
import { fetchAllPages } from '../../lib/pagination';
import type { AreaDto, BranchDto } from '../../lib/types';
import { useIdempotencyKey } from '../../lib/use-idempotency-key';
import { ErrorBanner, SuccessBanner, TruncatedNotice } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { StationRoutesSection } from './StationRoutesSection';
import { StationsTable } from './StationsTable';
import { StructureTabs } from './StructureTabs';

export function StationsView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canWrite = hasPermission('stations.write');
  const createKey = useIdempotencyKey();

  const [branches, setBranches] = useState<BranchDto[]>([]);
  const [branchId, setBranchId] = useState<string>('');
  const [areas, setAreas] = useState<AreaDto[]>([]);
  const [stations, setStations] = useState<StationDto[]>([]);
  const [routes, setRoutes] = useState<StationRouteDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [truncated, setTruncated] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await fetchAllPages<BranchDto>('/branches', { archived: 'exclude' });
        if (!active) return;
        setBranches(res.items);
        setTruncated(res.truncated);
        setBranchId(res.items[0]?.id ?? '');
      } catch (err) {
        if (active) setError(err);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const loadBranch = useCallback(async (id: string) => {
    if (!id) return;
    setLoading(true);
    setError(undefined);
    try {
      const [stationRes, areaRes] = await Promise.all([
        apiRequest<StationListDto>(`/branches/${id}/stations`),
        fetchAllPages<AreaDto>('/areas', { branchId: id, archived: 'exclude' }),
      ]);
      setStations([...stationRes.data.stations]);
      setRoutes([...stationRes.data.routes]);
      setAreas(areaRes.items);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (branchId) void loadBranch(branchId);
  }, [branchId, loadBranch]);

  const activeStations = stations.filter((s) => s.archivedAt === null);

  const createStation = async (name: string) => {
    if (!canWrite || !branchId || busyId) return;
    setBusyId('create');
    setError(undefined);
    setSuccess(null);
    const body = { name, position: activeStations.length };
    const path = `/branches/${branchId}/stations`;
    try {
      await apiRequest<StationDto>(path, {
        method: 'POST',
        body,
        idempotencyKey: createKey.keyFor(path, body),
      });
      createKey.succeeded();
      setSuccess(i18n.t('app.saved'));
      await loadBranch(branchId);
    } catch (err) {
      createKey.failed(err);
      setError(err);
    } finally {
      setBusyId(null);
    }
  };

  const renameStation = async (id: string, version: number, name: string) => {
    if (!canWrite || busyId) return;
    setBusyId(id);
    setError(undefined);
    setSuccess(null);
    try {
      await apiRequest<StationDto>(`/stations/${id}`, {
        method: 'PATCH',
        ifMatch: version,
        body: { name },
      });
      setSuccess(i18n.t('app.saved'));
      await loadBranch(branchId);
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) await loadBranch(branchId);
      setError(err);
    } finally {
      setBusyId(null);
    }
  };

  const reorder = async (index: number, delta: -1 | 1) => {
    const a = activeStations[index];
    const b = activeStations[index + delta];
    if (!canWrite || !a || !b || busyId) return;
    setBusyId(a.id);
    setError(undefined);
    try {
      const nextA = b.position === a.position ? index + delta : b.position;
      const nextB = b.position === a.position ? index : a.position;
      await apiRequest(`/stations/${a.id}`, {
        method: 'PATCH',
        ifMatch: a.version,
        body: { position: nextA },
      });
      await apiRequest(`/stations/${b.id}`, {
        method: 'PATCH',
        ifMatch: b.version,
        body: { position: nextB },
      });
      await loadBranch(branchId);
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) await loadBranch(branchId);
      setError(err);
    } finally {
      setBusyId(null);
    }
  };

  const archiveStation = async (station: StationDto) => {
    if (!canWrite || busyId) return;
    setBusyId(station.id);
    setError(undefined);
    setSuccess(null);
    try {
      await apiRequest(`/stations/${station.id}/archive`, {
        method: 'POST',
        ifMatch: station.version,
      });
      setSuccess(i18n.t('app.saved'));
      await loadBranch(branchId);
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) await loadBranch(branchId);
      setError(err);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('stations.title')}</h1>
      <StructureTabs />
      <TruncatedNotice truncated={truncated} />
      <ErrorBanner error={error} />
      <SuccessBanner message={success} />

      <div className={ui.card}>
        <div className={ui.field}>
          <label htmlFor="stations-branch">{i18n.t('ops.branch')}</label>
          <select
            id="stations-branch"
            className={ui.select}
            value={branchId}
            onChange={(e) => setBranchId(e.target.value)}
            data-testid="stations-branch-select"
          >
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : !branchId ? (
        <p className={ui.muted}>{i18n.t('ops.noBranches')}</p>
      ) : (
        <>
          <StationsTable
            stations={stations}
            canWrite={canWrite}
            busyId={busyId}
            onCreate={createStation}
            onRename={renameStation}
            onReorder={reorder}
            onArchive={archiveStation}
          />
          <StationRoutesSection
            branchId={branchId}
            areas={areas}
            stations={stations}
            routes={routes}
            canWrite={canWrite}
            onChanged={() => loadBranch(branchId)}
            onError={setError}
          />
        </>
      )}
    </div>
  );
}
