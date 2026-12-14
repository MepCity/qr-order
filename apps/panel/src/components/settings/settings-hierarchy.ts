import { localize } from '@qr/domain';
import { fetchAllPages } from '../../lib/pagination';
import type { AreaDto, BranchDto, PointDto, SettingsScope } from '../../lib/types';

export interface SettingsHierarchy {
  readonly branches: BranchDto[];
  readonly areas: AreaDto[];
  readonly points: PointDto[];
  readonly truncated: boolean;
}

export const EMPTY_HIERARCHY: SettingsHierarchy = {
  branches: [],
  areas: [],
  points: [],
  truncated: false,
};

export function settingsNodeOptions(
  scope: SettingsScope,
  tenant: { readonly id: string; readonly name: string } | null,
  h: SettingsHierarchy,
  uiLocale: string,
): { readonly id: string; readonly name: string }[] {
  if (scope === 'tenant') return tenant ? [{ id: tenant.id, name: tenant.name }] : [];
  if (scope === 'branch') return h.branches.map((b) => ({ id: b.id, name: b.name }));
  if (scope === 'area') return h.areas.map((a) => ({ id: a.id, name: a.name }));
  return h.points.map((p) => {
    const br = h.branches.find((b) => b.id === p.branchId);
    return { id: p.id, name: localize(p.label, uiLocale, br?.defaultLocale ?? 'tr') };
  });
}

export async function loadSettingsHierarchy(signal: AbortSignal) {
  const [bn, ar, pt] = await Promise.all([
    fetchAllPages<BranchDto>('/branches', {}, signal),
    fetchAllPages<AreaDto>('/areas', {}, signal),
    fetchAllPages<PointDto>('/points', {}, signal),
  ]);
  return {
    branches: bn.items,
    areas: ar.items,
    points: pt.items,
    truncated: bn.truncated || ar.truncated || pt.truncated,
  };
}
