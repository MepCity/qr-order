'use client';

import { localize } from '@qr/domain';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import type { AreaDto, BranchDto, BrandDto, PageDto, PointDto } from '../../lib/types';
import { ErrorBanner } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { AreaForm, PointForm } from './AreaPointForms';
import { BranchForm, BrandForm } from './BrandBranchForms';
import styles from './Structure.module.css';

type ModalState =
  | null
  | { readonly kind: 'create-brand' }
  | { readonly kind: 'edit-brand'; readonly brand: BrandDto }
  | { readonly kind: 'create-branch'; readonly brandId: string }
  | { readonly kind: 'edit-branch'; readonly branch: BranchDto }
  | { readonly kind: 'create-area'; readonly branchId: string }
  | { readonly kind: 'edit-area'; readonly area: AreaDto }
  | { readonly kind: 'create-point'; readonly branch: BranchDto; readonly areaId: string | null };

export function StructureView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canWrite = hasPermission('structure.write');

  const [archived, setArchived] = useState<'exclude' | 'include' | 'only'>('exclude');
  const [brands, setBrands] = useState<BrandDto[]>([]);
  const [branches, setBranches] = useState<BranchDto[]>([]);
  const [areas, setAreas] = useState<AreaDto[]>([]);
  const [points, setPoints] = useState<PointDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(undefined);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalState>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    const qs = `?archived=${archived}&limit=100`;
    try {
      const [br, bn, ar, pt] = await Promise.all([
        apiRequest<PageDto<BrandDto>>('/brands' + qs),
        apiRequest<PageDto<BranchDto>>('/branches' + qs),
        apiRequest<PageDto<AreaDto>>('/areas' + qs),
        apiRequest<PageDto<PointDto>>('/points' + qs),
      ]);
      setBrands([...br.data.items]);
      setBranches([...bn.data.items]);
      setAreas([...ar.data.items]);
      setPoints([...pt.data.items]);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [archived]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const toggleArchive = async (
    resource: 'brands' | 'branches' | 'areas' | 'points',
    id: string,
    version: number,
    isArchived: boolean,
  ) => {
    if (busyId) return;
    setBusyId(id);
    setError(undefined);
    try {
      await apiRequest(`/${resource}/${id}/${isArchived ? 'restore' : 'archive'}`, {
        method: 'POST',
        ifMatch: version,
      });
      await loadAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusyId(null);
    }
  };

  const renderPointRow = (point: PointDto, branch: BranchDto) => {
    const labelText = localize(point.label, i18n.ui, branch.defaultLocale);
    return (
      <li key={point.id} className={styles.pointItem} data-testid={`point-row-${point.id}`}>
        <div>
          <Link href={`/yapi/nokta/${point.id}`}>
            <strong>{labelText}</strong>
          </Link>{' '}
          <span className={ui.badge}>{i18n.t(`structure.kind.${point.kind}`)}</span>
          {point.archivedAt && <span className={ui.badge}>{i18n.t('status.archived')}</span>}
        </div>
        <div className={ui.inlineActions}>
          <Link href={`/yapi/nokta/${point.id}`} className={`${ui.button} ${ui.smallBtn}`}>
            {i18n.t('structure.pointDetail')}
          </Link>
          {canWrite && (
            <button
              type="button"
              className={`${ui.button} ${ui.smallBtn}`}
              disabled={busyId === point.id}
              onClick={() =>
                void toggleArchive('points', point.id, point.version, Boolean(point.archivedAt))
              }
            >
              {point.archivedAt ? i18n.t('action.restore') : i18n.t('action.archive')}
            </button>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className={ui.stack}>
      <div className={styles.nodeHeader}>
        <h1 className={ui.pageTitle}>{i18n.t('structure.title')}</h1>
        <div className={ui.inlineActions}>
          <label htmlFor="structure-archived" className={ui.muted}>
            {i18n.t('filter.archived')}
          </label>
          <select
            id="structure-archived"
            className={ui.select}
            value={archived}
            onChange={(e) => setArchived(e.target.value as 'exclude' | 'include' | 'only')}
          >
            <option value="exclude">{i18n.t('filter.archived.exclude')}</option>
            <option value="include">{i18n.t('filter.archived.include')}</option>
            <option value="only">{i18n.t('filter.archived.only')}</option>
          </select>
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

      <ErrorBanner error={error} />

      {modal?.kind === 'create-brand' && (
        <BrandForm
          onDone={async () => {
            setModal(null);
            await loadAll();
          }}
          onCancel={() => setModal(null)}
        />
      )}
      {modal?.kind === 'edit-brand' && (
        <BrandForm
          brand={modal.brand}
          onDone={async () => {
            setModal(null);
            await loadAll();
          }}
          onCancel={() => setModal(null)}
        />
      )}
      {modal?.kind === 'create-branch' && (
        <BranchForm
          brandId={modal.brandId}
          onDone={async () => {
            setModal(null);
            await loadAll();
          }}
          onCancel={() => setModal(null)}
        />
      )}
      {modal?.kind === 'edit-branch' && (
        <BranchForm
          brandId={modal.branch.brandId}
          branch={modal.branch}
          onDone={async () => {
            setModal(null);
            await loadAll();
          }}
          onCancel={() => setModal(null)}
        />
      )}
      {modal?.kind === 'create-area' && (
        <AreaForm
          branchId={modal.branchId}
          onDone={async () => {
            setModal(null);
            await loadAll();
          }}
          onCancel={() => setModal(null)}
        />
      )}
      {modal?.kind === 'edit-area' && (
        <AreaForm
          branchId={modal.area.branchId}
          area={modal.area}
          onDone={async () => {
            setModal(null);
            await loadAll();
          }}
          onCancel={() => setModal(null)}
        />
      )}
      {modal?.kind === 'create-point' && (
        <PointForm
          branch={modal.branch}
          areas={areas.filter((a) => a.branchId === modal.branch.id)}
          initialAreaId={modal.areaId}
          onDone={async () => {
            setModal(null);
            await loadAll();
          }}
          onCancel={() => setModal(null)}
        />
      )}

      {loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : brands.length === 0 ? (
        <p className={ui.muted}>{i18n.t('app.empty')}</p>
      ) : (
        brands.map((brand) => {
          const brandBranches = branches.filter((b) => b.brandId === brand.id);
          return (
            <section key={brand.id} className={styles.treeBrand} data-testid={`brand-${brand.id}`}>
              <div className={styles.nodeHeader}>
                <div>
                  <strong>{brand.name}</strong> <span className={styles.meta}>({brand.theme})</span>{' '}
                  {brand.archivedAt && (
                    <span className={ui.badge}>{i18n.t('status.archived')}</span>
                  )}
                </div>
                {canWrite && (
                  <div className={ui.inlineActions}>
                    <button
                      type="button"
                      className={`${ui.button} ${ui.smallBtn}`}
                      onClick={() => setModal({ kind: 'create-branch', brandId: brand.id })}
                    >
                      {i18n.t('structure.newBranch')}
                    </button>
                    <button
                      type="button"
                      className={`${ui.button} ${ui.smallBtn}`}
                      onClick={() => setModal({ kind: 'edit-brand', brand })}
                    >
                      {i18n.t('action.edit')}
                    </button>
                    <button
                      type="button"
                      className={`${ui.button} ${ui.smallBtn}`}
                      disabled={busyId === brand.id}
                      onClick={() =>
                        void toggleArchive(
                          'brands',
                          brand.id,
                          brand.version,
                          Boolean(brand.archivedAt),
                        )
                      }
                    >
                      {brand.archivedAt ? i18n.t('action.restore') : i18n.t('action.archive')}
                    </button>
                  </div>
                )}
              </div>

              {brandBranches.map((branch) => {
                const branchAreas = areas.filter((a) => a.branchId === branch.id);
                const branchPoints = points.filter((p) => p.branchId === branch.id);
                const unassigned = branchPoints.filter((p) => p.areaId === null);
                return (
                  <div
                    key={branch.id}
                    className={styles.treeBranch}
                    data-testid={`branch-${branch.id}`}
                  >
                    <div className={styles.nodeHeader}>
                      <div>
                        <strong>{branch.name}</strong>{' '}
                        <span className={styles.meta}>
                          {branch.currency} · {branch.timeZone} · {branch.locales.join(', ')} (
                          {branch.defaultLocale})
                        </span>{' '}
                        {branch.archivedAt && (
                          <span className={ui.badge}>{i18n.t('status.archived')}</span>
                        )}
                      </div>
                      {canWrite && (
                        <div className={ui.inlineActions}>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            onClick={() => setModal({ kind: 'create-area', branchId: branch.id })}
                          >
                            {i18n.t('structure.newArea')}
                          </button>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            onClick={() => setModal({ kind: 'create-point', branch, areaId: null })}
                          >
                            {i18n.t('structure.newPoint')}
                          </button>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            onClick={() => setModal({ kind: 'edit-branch', branch })}
                          >
                            {i18n.t('action.edit')}
                          </button>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            disabled={busyId === branch.id}
                            onClick={() =>
                              void toggleArchive(
                                'branches',
                                branch.id,
                                branch.version,
                                Boolean(branch.archivedAt),
                              )
                            }
                          >
                            {branch.archivedAt
                              ? i18n.t('action.restore')
                              : i18n.t('action.archive')}
                          </button>
                        </div>
                      )}
                    </div>

                    {branchAreas.map((area) => {
                      const areaPoints = branchPoints.filter((p) => p.areaId === area.id);
                      return (
                        <div
                          key={area.id}
                          className={styles.treeArea}
                          data-testid={`area-${area.id}`}
                        >
                          <div className={styles.nodeHeader}>
                            <div>
                              <strong>{area.name}</strong>{' '}
                              {area.archivedAt && (
                                <span className={ui.badge}>{i18n.t('status.archived')}</span>
                              )}
                            </div>
                            {canWrite && (
                              <div className={ui.inlineActions}>
                                <button
                                  type="button"
                                  className={`${ui.button} ${ui.smallBtn}`}
                                  onClick={() =>
                                    setModal({ kind: 'create-point', branch, areaId: area.id })
                                  }
                                >
                                  {i18n.t('structure.newPoint')}
                                </button>
                                <button
                                  type="button"
                                  className={`${ui.button} ${ui.smallBtn}`}
                                  onClick={() => setModal({ kind: 'edit-area', area })}
                                >
                                  {i18n.t('action.edit')}
                                </button>
                                <button
                                  type="button"
                                  className={`${ui.button} ${ui.smallBtn}`}
                                  disabled={busyId === area.id}
                                  onClick={() =>
                                    void toggleArchive(
                                      'areas',
                                      area.id,
                                      area.version,
                                      Boolean(area.archivedAt),
                                    )
                                  }
                                >
                                  {area.archivedAt
                                    ? i18n.t('action.restore')
                                    : i18n.t('action.archive')}
                                </button>
                              </div>
                            )}
                          </div>
                          {areaPoints.length > 0 && (
                            <ul className={styles.pointList}>
                              {areaPoints.map((pt) => renderPointRow(pt, branch))}
                            </ul>
                          )}
                        </div>
                      );
                    })}

                    {unassigned.length > 0 && (
                      <div className={styles.treeArea}>
                        <div className={styles.meta}>{i18n.t('structure.unassignedPoints')}</div>
                        <ul className={styles.pointList}>
                          {unassigned.map((pt) => renderPointRow(pt, branch))}
                        </ul>
                      </div>
                    )}
                  </div>
                );
              })}
            </section>
          );
        })
      )}
    </div>
  );
}
