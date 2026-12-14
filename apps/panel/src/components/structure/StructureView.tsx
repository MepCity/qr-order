'use client';

import { useState } from 'react';
import { useI18n } from '../../i18n/context';
import { ErrorBanner } from '../Feedback';
import { ArchiveFilterSelect, type ArchiveFilter } from '../FormPrimitives';
import { LoadMoreBar } from '../ListPrimitives';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { AreaForm } from './AreaForm';
import { BranchForm } from './BranchForm';
import { BrandForm } from './BrandForm';
import { PointForm } from './PointForm';
import styles from './Structure.module.css';
import { StructureTabs } from './StructureTabs';
import { StructureTree, type StructureModalState } from './StructureTree';
import { useStructureData } from './use-structure-data';

export function StructureView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canWrite = hasPermission('structure.write');

  const [archived, setArchived] = useState<ArchiveFilter>('exclude');
  const [modal, setModal] = useState<StructureModalState>(null);
  const { brands, branches, areas, points, loading, error, busyId, reloadAll, toggleArchive } =
    useStructureData(archived);

  const finishModal = async () => {
    setModal(null);
    await reloadAll();
  };

  return (
    <div className={ui.stack}>
      <div className={styles.nodeHeader}>
        <h1 className={ui.pageTitle}>{i18n.t('structure.title')}</h1>
        <div className={ui.inlineActions}>
          <label htmlFor="structure-archived" className={ui.muted}>
            {i18n.t('filter.archived')}
          </label>
          <ArchiveFilterSelect
            id="structure-archived"
            value={archived}
            onChange={setArchived}
            compact
          />
          {canWrite && (
            <button
              type="button"
              className={`${ui.button} ${ui.primary}`}
              onClick={() => setModal({ kind: 'create-brand' })}
              data-testid="new-brand-btn"
            >
              {i18n.t('structure.newBrand')}
            </button>
          )}
        </div>
      </div>

      <StructureTabs />
      <ErrorBanner error={error} />

      {modal?.kind === 'create-brand' && (
        <BrandForm onDone={finishModal} onCancel={() => setModal(null)} />
      )}
      {modal?.kind === 'edit-brand' && (
        <BrandForm brand={modal.brand} onDone={finishModal} onCancel={() => setModal(null)} />
      )}
      {modal?.kind === 'create-branch' && (
        <BranchForm brandId={modal.brandId} onDone={finishModal} onCancel={() => setModal(null)} />
      )}
      {modal?.kind === 'edit-branch' && (
        <BranchForm
          brandId={modal.branch.brandId}
          branch={modal.branch}
          onDone={finishModal}
          onCancel={() => setModal(null)}
        />
      )}
      {modal?.kind === 'create-area' && (
        <AreaForm branchId={modal.branchId} onDone={finishModal} onCancel={() => setModal(null)} />
      )}
      {modal?.kind === 'edit-area' && (
        <AreaForm
          branchId={modal.area.branchId}
          area={modal.area}
          onDone={finishModal}
          onCancel={() => setModal(null)}
        />
      )}
      {modal?.kind === 'create-point' && (
        <PointForm
          branch={modal.branch}
          areas={areas.items.filter((a) => a.branchId === modal.branch.id)}
          initialAreaId={modal.areaId}
          onDone={finishModal}
          onCancel={() => setModal(null)}
        />
      )}

      {loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : brands.items.length === 0 ? (
        <p className={ui.muted}>{i18n.t('app.empty')}</p>
      ) : (
        <StructureTree
          brands={brands.items}
          branches={branches.items}
          areas={areas.items}
          points={points.items}
          canWrite={canWrite}
          busyId={busyId}
          onOpenModal={setModal}
          onToggleArchive={(res, id, ver, isArch) => void toggleArchive(res, id, ver, isArch)}
        />
      )}

      <div className={ui.stack}>
        <LoadMoreBar
          count={brands.items.length}
          hasMore={brands.nextCursor !== null}
          loadingMore={brands.loadingMore}
          onLoadMore={() => void brands.loadMore()}
          label={`${i18n.t('action.loadMore')} (${i18n.t('structure.brands')})`}
          testId="load-more-brands"
        />
        {branches.nextCursor !== null && (
          <LoadMoreBar
            count={branches.items.length}
            hasMore
            loadingMore={branches.loadingMore}
            onLoadMore={() => void branches.loadMore()}
            label={`${i18n.t('action.loadMore')} (${i18n.t('structure.branches')})`}
            testId="load-more-branches"
          />
        )}
        {areas.nextCursor !== null && (
          <LoadMoreBar
            count={areas.items.length}
            hasMore
            loadingMore={areas.loadingMore}
            onLoadMore={() => void areas.loadMore()}
            label={`${i18n.t('action.loadMore')} (${i18n.t('structure.areas')})`}
            testId="load-more-areas"
          />
        )}
        {points.nextCursor !== null && (
          <LoadMoreBar
            count={points.items.length}
            hasMore
            loadingMore={points.loadingMore}
            onLoadMore={() => void points.loadMore()}
            label={`${i18n.t('action.loadMore')} (${i18n.t('structure.points')})`}
            testId="load-more-points"
          />
        )}
      </div>
    </div>
  );
}
