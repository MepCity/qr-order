'use client';

import { useCallback, useMemo, useState } from 'react';
import { apiRequest } from '../../lib/client';
import type { AreaDto, BranchDto, BrandDto, PointDto } from '../../lib/types';
import { usePaginatedList } from '../../lib/use-paginated-list';
import type { ArchiveFilter } from '../FormPrimitives';

export type StructureResourceName = 'brands' | 'branches' | 'areas' | 'points';

export function useStructureData(archived: ArchiveFilter) {
  const params = useMemo(() => ({ archived }), [archived]);
  const byId = useCallback((item: { readonly id: string }) => item.id, []);

  const brands = usePaginatedList<BrandDto>('/brands', params, byId);
  const branches = usePaginatedList<BranchDto>('/branches', params, byId);
  const areas = usePaginatedList<AreaDto>('/areas', params, byId);
  const points = usePaginatedList<PointDto>('/points', params, byId);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(undefined);

  const reloadAll = useCallback(async () => {
    setActionError(undefined);
    await Promise.all([brands.reload(), branches.reload(), areas.reload(), points.reload()]);
  }, [brands, branches, areas, points]);

  const toggleArchive = useCallback(
    async (resource: StructureResourceName, id: string, version: number, isArchived: boolean) => {
      if (busyId) return;
      setBusyId(id);
      setActionError(undefined);
      try {
        await apiRequest(`/${resource}/${id}/${isArchived ? 'restore' : 'archive'}`, {
          method: 'POST',
          ifMatch: version,
        });
        await reloadAll();
      } catch (err) {
        setActionError(err);
      } finally {
        setBusyId(null);
      }
    },
    [busyId, reloadAll],
  );

  const loading = brands.loading || branches.loading || areas.loading || points.loading;
  const error = actionError ?? brands.error ?? branches.error ?? areas.error ?? points.error;

  return { brands, branches, areas, points, loading, error, busyId, reloadAll, toggleArchive };
}
