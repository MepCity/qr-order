'use client';

import { useI18n } from '../../i18n/context';
import type { AreaDto, BranchDto, BrandDto, PointDto } from '../../lib/types';
import ui from '../ui.module.css';
import styles from './Structure.module.css';
import { StructureBranchCard } from './StructureBranchCard';
import type { StructureResourceName } from './use-structure-data';

export type StructureModalState =
  | null
  | { readonly kind: 'create-brand' }
  | { readonly kind: 'edit-brand'; readonly brand: BrandDto }
  | { readonly kind: 'create-branch'; readonly brandId: string }
  | { readonly kind: 'edit-branch'; readonly branch: BranchDto }
  | { readonly kind: 'create-area'; readonly branchId: string }
  | { readonly kind: 'edit-area'; readonly area: AreaDto }
  | { readonly kind: 'create-point'; readonly branch: BranchDto; readonly areaId: string | null };

export function StructureTree({
  brands,
  branches,
  areas,
  points,
  canWrite,
  busyId,
  onOpenModal,
  onToggleArchive,
}: {
  brands: readonly BrandDto[];
  branches: readonly BranchDto[];
  areas: readonly AreaDto[];
  points: readonly PointDto[];
  canWrite: boolean;
  busyId: string | null;
  onOpenModal: (modal: StructureModalState) => void;
  onToggleArchive: (
    resource: StructureResourceName,
    id: string,
    version: number,
    isArchived: boolean,
  ) => void;
}) {
  const { i18n } = useI18n();

  return (
    <>
      {brands.map((brand) => {
        const brandBranches = branches.filter((b) => b.brandId === brand.id);
        return (
          <section key={brand.id} className={styles.treeBrand} data-testid={`brand-${brand.id}`}>
            <div className={styles.nodeHeader}>
              <div>
                <strong>{brand.name}</strong> <span className={styles.meta}>({brand.theme})</span>{' '}
                {brand.archivedAt && <span className={ui.badge}>{i18n.t('status.archived')}</span>}
              </div>
              {canWrite && (
                <div className={ui.inlineActions}>
                  <button
                    type="button"
                    className={`${ui.button} ${ui.smallBtn}`}
                    onClick={() => onOpenModal({ kind: 'create-branch', brandId: brand.id })}
                  >
                    {i18n.t('structure.newBranch')}
                  </button>
                  <button
                    type="button"
                    className={`${ui.button} ${ui.smallBtn}`}
                    onClick={() => onOpenModal({ kind: 'edit-brand', brand })}
                  >
                    {i18n.t('action.edit')}
                  </button>
                  <button
                    type="button"
                    className={`${ui.button} ${ui.smallBtn}`}
                    disabled={busyId === brand.id}
                    onClick={() =>
                      onToggleArchive('brands', brand.id, brand.version, Boolean(brand.archivedAt))
                    }
                  >
                    {brand.archivedAt ? i18n.t('action.restore') : i18n.t('action.archive')}
                  </button>
                </div>
              )}
            </div>
            {brandBranches.map((branch) => (
              <StructureBranchCard
                key={branch.id}
                branch={branch}
                areas={areas.filter((a) => a.branchId === branch.id)}
                points={points.filter((p) => p.branchId === branch.id)}
                canWrite={canWrite}
                busyId={busyId}
                onOpenModal={onOpenModal}
                onToggleArchive={onToggleArchive}
              />
            ))}
          </section>
        );
      })}
    </>
  );
}
