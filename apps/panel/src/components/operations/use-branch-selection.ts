'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../lib/client';
import { resolveStationSelection } from '../../lib/ops-helpers';
import { readOpsSelection, writeOpsSelection } from '../../lib/ops-storage';
import type { StationDto, StationListDto, StockOutDto } from '../../lib/ops-types';
import { fetchAllPages } from '../../lib/pagination';
import type { BranchDto } from '../../lib/types';

export interface BranchSelectionState {
  readonly branches: readonly BranchDto[];
  readonly branchId: string | null;
  readonly activeBranch: BranchDto | null;
  readonly stations: readonly StationDto[];
  readonly stockOuts: readonly StockOutDto[];
  readonly stationId: string | null;
  readonly loadingBranches: boolean;
  readonly truncated: boolean;
  readonly error: unknown;
  readonly selectBranch: (id: string) => void;
  readonly selectStation: (id: string | null) => void;
  readonly reloadStations: () => Promise<void>;
}

/**
 * Loads active branches and (optionally) the selected branch's stations, remembering the
 * branch/station UUIDs per device in localStorage. Storage is read once, as the first default;
 * after that this screen's own choice holds (resolveStationSelection).
 */
export function useBranchSelection(withStations = false): BranchSelectionState {
  const [branches, setBranches] = useState<BranchDto[]>([]);
  const [branchId, setBranchId] = useState<string | null>(null);
  const [stations, setStations] = useState<StationDto[]>([]);
  const [stockOuts, setStockOuts] = useState<StockOutDto[]>([]);
  const [stationId, setStationId] = useState<string | null>(null);
  const [loadingBranches, setLoadingBranches] = useState(true);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  // The branch whose station choice this screen already made (from storage or by hand).
  const stationsChosenFor = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingBranches(true);
    setError(undefined);
    void (async () => {
      try {
        const res = await fetchAllPages<BranchDto>('/branches', { archived: 'exclude' });
        if (!active) return;
        setBranches(res.items);
        setTruncated(res.truncated);
        const saved = readOpsSelection();
        const match = saved.branchId && res.items.some((b) => b.id === saved.branchId);
        const nextBranch = match ? saved.branchId : (res.items[0]?.id ?? null);
        setBranchId(nextBranch);
        if (nextBranch !== saved.branchId) {
          writeOpsSelection({ branchId: nextBranch, stationId: null });
        }
      } catch (err) {
        if (active) setError(err);
      } finally {
        if (active) setLoadingBranches(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const reloadStations = useCallback(async () => {
    if (!withStations || !branchId) {
      setStations([]);
      setStockOuts([]);
      return;
    }
    try {
      const { data } = await apiRequest<StationListDto>(`/branches/${branchId}/stations`);
      const liveStations = data.stations.filter((s) => s.archivedAt === null);
      setStations(liveStations);
      setStockOuts([...data.stockOuts]);
      const initialized = stationsChosenFor.current === branchId;
      const saved = initialized ? { branchId: null, stationId: null } : readOpsSelection();
      stationsChosenFor.current = branchId;
      setStationId((current) =>
        resolveStationSelection({
          initialized,
          current,
          saved,
          branchId,
          liveStationIds: liveStations.map((s) => s.id),
        }),
      );
    } catch (err) {
      setError(err);
    }
  }, [withStations, branchId]);

  useEffect(() => {
    void reloadStations();
  }, [reloadStations]);

  const selectBranch = useCallback((id: string) => {
    setBranchId(id);
    setStationId(null);
    writeOpsSelection({ branchId: id, stationId: null });
  }, []);

  const selectStation = useCallback(
    (id: string | null) => {
      setStationId(id);
      writeOpsSelection({ branchId, stationId: id });
    },
    [branchId],
  );

  const activeBranch = branches.find((b) => b.id === branchId) ?? null;

  return {
    branches,
    branchId,
    activeBranch,
    stations,
    stockOuts,
    stationId,
    loadingBranches,
    truncated,
    error,
    selectBranch,
    selectStation,
    reloadStations,
  };
}
