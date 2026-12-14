'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { useI18n } from '../../i18n/context';
import type { LiveStreamState } from '../../lib/live-stream';
import type { StationDto } from '../../lib/ops-types';
import type { BranchDto } from '../../lib/types';
import ui from '../ui.module.css';
import { ConnectionStatus } from './ConnectionStatus';
import styles from './Operations.module.css';

export function OperationsTabs() {
  const pathname = usePathname();
  const { i18n } = useI18n();
  const tabs = [
    { href: '/operasyon/istasyon', label: i18n.t('ops.tab.station') },
    { href: '/operasyon/servis', label: i18n.t('ops.tab.pass') },
    { href: '/operasyon/gelen', label: i18n.t('ops.tab.inbox') },
    { href: '/operasyon/adisyonlar', label: i18n.t('ops.tab.checks') },
  ];
  return (
    <nav aria-label={i18n.t('ops.title')} className={ui.tabs}>
      {tabs.map((tab) => {
        const active = pathname.startsWith(tab.href);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? 'page' : undefined}
            className={`${ui.tabLink} ${active ? ui.tabLinkActive : ''}`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function OperationsHeader({
  title,
  branches,
  branchId,
  onBranchChange,
  stations,
  stationId,
  onStationChange,
  stream,
  extra,
}: {
  readonly title: string;
  readonly branches: readonly BranchDto[];
  readonly branchId: string | null;
  readonly onBranchChange: (id: string) => void;
  readonly stations?: readonly StationDto[];
  readonly stationId?: string | null;
  readonly onStationChange?: (id: string | null) => void;
  readonly stream: LiveStreamState;
  readonly extra?: ReactNode;
}) {
  const { i18n } = useI18n();

  return (
    <div className={ui.stack}>
      <div className={styles.topControls}>
        <h1 className={ui.pageTitle}>{title}</h1>
        <ConnectionStatus stream={stream} />
      </div>
      <OperationsTabs />
      <div className={`${ui.card} ${styles.topControls}`}>
        <div className={styles.pickerGroup}>
          <div className={ui.field}>
            <label htmlFor="ops-branch-select">{i18n.t('ops.branch')}</label>
            <select
              id="ops-branch-select"
              className={ui.select}
              value={branchId ?? ''}
              onChange={(e) => {
                if (e.target.value) onBranchChange(e.target.value);
              }}
              data-testid="ops-branch-select"
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          {stations && onStationChange && (
            <div className={ui.field}>
              <label htmlFor="ops-station-select">{i18n.t('ops.station')}</label>
              <select
                id="ops-station-select"
                className={ui.select}
                value={stationId ?? ''}
                onChange={(e) => onStationChange(e.target.value || null)}
                data-testid="ops-station-select"
              >
                <option value="">{i18n.t('ops.allStations')}</option>
                {stations.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        {extra && <div className={ui.inlineActions}>{extra}</div>}
      </div>
    </div>
  );
}
