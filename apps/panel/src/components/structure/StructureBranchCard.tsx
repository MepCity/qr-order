'use client';

import { localize } from '@qr/domain';
import Link from 'next/link';
import { useI18n } from '../../i18n/context';
import type { AreaDto, BranchDto, PointDto } from '../../lib/types';
import ui from '../ui.module.css';
import styles from './Structure.module.css';
import type { StructureModalState } from './StructureTree';
import type { StructureResourceName } from './use-structure-data';

function PointList({
  points,
  branch,
  canWrite,
  busyId,
  onToggleArchive,
}: {
  points: readonly PointDto[];
  branch: BranchDto;
  canWrite: boolean;
  busyId: string | null;
  onToggleArchive: (
    resource: StructureResourceName,
    id: string,
    version: number,
    isArchived: boolean,
  ) => void;
}) {
  const { i18n } = useI18n();
  return (
    <ul className={styles.pointList}>
      {points.map((point) => (
        <li key={point.id} className={styles.pointItem} data-testid={`point-row-${point.id}`}>
          <div>
            <Link href={`/yapi/nokta/${point.id}`}>
              <strong>{localize(point.label, i18n.ui, branch.defaultLocale)}</strong>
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
                  onToggleArchive('points', point.id, point.version, Boolean(point.archivedAt))
                }
              >
                {point.archivedAt ? i18n.t('action.restore') : i18n.t('action.archive')}
              </button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function StructureBranchCard({
  branch,
  areas,
  points,
  canWrite,
  busyId,
  onOpenModal,
  onToggleArchive,
}: {
  branch: BranchDto;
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
  const unassigned = points.filter((p) => p.areaId === null);

  return (
    <div className={styles.treeBranch} data-testid={`branch-${branch.id}`}>
      <div className={styles.nodeHeader}>
        <div>
          <strong>{branch.name}</strong>{' '}
          <span className={styles.meta}>
            {branch.currency} · {branch.timeZone} · {branch.locales.join(', ')} (
            {branch.defaultLocale})
          </span>{' '}
          {branch.archivedAt && <span className={ui.badge}>{i18n.t('status.archived')}</span>}
        </div>
        {canWrite && (
          <div className={ui.inlineActions}>
            <button
              type="button"
              className={`${ui.button} ${ui.smallBtn}`}
              onClick={() => onOpenModal({ kind: 'create-area', branchId: branch.id })}
            >
              {i18n.t('structure.newArea')}
            </button>
            <button
              type="button"
              className={`${ui.button} ${ui.smallBtn}`}
              onClick={() => onOpenModal({ kind: 'create-point', branch, areaId: null })}
            >
              {i18n.t('structure.newPoint')}
            </button>
            <button
              type="button"
              className={`${ui.button} ${ui.smallBtn}`}
              onClick={() => onOpenModal({ kind: 'edit-branch', branch })}
            >
              {i18n.t('action.edit')}
            </button>
            <button
              type="button"
              className={`${ui.button} ${ui.smallBtn}`}
              disabled={busyId === branch.id}
              onClick={() =>
                onToggleArchive('branches', branch.id, branch.version, Boolean(branch.archivedAt))
              }
            >
              {branch.archivedAt ? i18n.t('action.restore') : i18n.t('action.archive')}
            </button>
          </div>
        )}
      </div>

      {areas.map((area) => {
        const areaPoints = points.filter((p) => p.areaId === area.id);
        return (
          <div key={area.id} className={styles.treeArea} data-testid={`area-${area.id}`}>
            <div className={styles.nodeHeader}>
              <div>
                <strong>{area.name}</strong>{' '}
                {area.archivedAt && <span className={ui.badge}>{i18n.t('status.archived')}</span>}
              </div>
              {canWrite && (
                <div className={ui.inlineActions}>
                  <button
                    type="button"
                    className={`${ui.button} ${ui.smallBtn}`}
                    onClick={() => onOpenModal({ kind: 'create-point', branch, areaId: area.id })}
                  >
                    {i18n.t('structure.newPoint')}
                  </button>
                  <button
                    type="button"
                    className={`${ui.button} ${ui.smallBtn}`}
                    onClick={() => onOpenModal({ kind: 'edit-area', area })}
                  >
                    {i18n.t('action.edit')}
                  </button>
                  <button
                    type="button"
                    className={`${ui.button} ${ui.smallBtn}`}
                    disabled={busyId === area.id}
                    onClick={() =>
                      onToggleArchive('areas', area.id, area.version, Boolean(area.archivedAt))
                    }
                  >
                    {area.archivedAt ? i18n.t('action.restore') : i18n.t('action.archive')}
                  </button>
                </div>
              )}
            </div>
            {areaPoints.length > 0 && (
              <PointList
                points={areaPoints}
                branch={branch}
                canWrite={canWrite}
                busyId={busyId}
                onToggleArchive={onToggleArchive}
              />
            )}
          </div>
        );
      })}

      {unassigned.length > 0 && (
        <div className={styles.treeArea}>
          <div className={styles.meta}>{i18n.t('structure.unassignedPoints')}</div>
          <PointList
            points={unassigned}
            branch={branch}
            canWrite={canWrite}
            busyId={busyId}
            onToggleArchive={onToggleArchive}
          />
        </div>
      )}
    </div>
  );
}
