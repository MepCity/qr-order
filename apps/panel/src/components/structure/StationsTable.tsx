'use client';

import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import type { StationDto } from '../../lib/ops-types';
import { canMoveDown, canMoveUp } from '../../lib/reorder';
import ui from '../ui.module.css';

export function StationsTable({
  stations,
  canWrite,
  busyId,
  onCreate,
  onRename,
  onReorder,
  onArchive,
}: {
  readonly stations: readonly StationDto[];
  readonly canWrite: boolean;
  readonly busyId: string | null;
  readonly onCreate: (name: string) => Promise<void>;
  readonly onRename: (id: string, version: number, name: string) => Promise<void>;
  readonly onReorder: (index: number, delta: -1 | 1) => Promise<void>;
  readonly onArchive: (station: StationDto) => Promise<void>;
}) {
  const { i18n } = useI18n();
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string; version: number } | null>(
    null,
  );
  const activeStations = stations.filter((s) => s.archivedAt === null);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || busyId) return;
    await onCreate(newName.trim());
    setNewName('');
  };

  const handleRename = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing || !editing.name.trim() || busyId) return;
    const { id, version, name } = editing;
    setEditing(null);
    await onRename(id, version, name.trim());
  };

  return (
    <section className={`${ui.card} ${ui.stack}`}>
      <h2 className={ui.sectionTitle}>{i18n.t('stations.list')}</h2>
      {canWrite && (
        <form onSubmit={(e) => void handleCreate(e)} className={ui.row}>
          <div className={ui.field}>
            <label htmlFor="new-station-name">{i18n.t('stations.new')}</label>
            <input
              id="new-station-name"
              type="text"
              className={ui.input}
              value={newName}
              disabled={busyId !== null}
              onChange={(e) => setNewName(e.target.value)}
              data-testid="new-station-name"
            />
          </div>
          <button
            type="submit"
            className={`${ui.button} ${ui.primary}`}
            disabled={busyId !== null || !newName.trim()}
            data-testid="create-station-btn"
          >
            {i18n.t('action.create')}
          </button>
        </form>
      )}

      {editing && (
        <form onSubmit={(e) => void handleRename(e)} className={ui.row}>
          <div className={ui.field}>
            <label htmlFor="edit-station-name">{i18n.t('stations.name')}</label>
            <input
              id="edit-station-name"
              type="text"
              className={ui.input}
              value={editing.name}
              disabled={busyId !== null}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              data-testid="edit-station-name"
            />
          </div>
          <button type="submit" className={`${ui.button} ${ui.primary}`} disabled={busyId !== null}>
            {i18n.t('action.save')}
          </button>
          <button type="button" className={ui.button} onClick={() => setEditing(null)}>
            {i18n.t('action.cancel')}
          </button>
        </form>
      )}

      <div className={ui.tableWrap}>
        <table className={ui.table}>
          <thead>
            <tr>
              <th>{i18n.t('stations.name')}</th>
              <th>{i18n.t('stations.position')}</th>
              <th>{i18n.t('qr.state')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {stations.map((station) => {
              const idx = activeStations.findIndex((s) => s.id === station.id);
              return (
                <tr key={station.id} data-testid={`station-row-${station.id}`}>
                  <td>
                    <strong>{station.name}</strong>
                  </td>
                  <td>{i18n.number(station.position)}</td>
                  <td>
                    <span className={ui.badge}>
                      {station.archivedAt ? i18n.t('status.archived') : i18n.t('status.active')}
                    </span>
                  </td>
                  <td>
                    {canWrite && !station.archivedAt && (
                      <div className={ui.inlineActions}>
                        <button
                          type="button"
                          className={`${ui.button} ${ui.smallBtn}`}
                          disabled={busyId !== null || !canMoveUp(idx)}
                          onClick={() => void onReorder(idx, -1)}
                        >
                          {i18n.t('action.moveUp')}
                        </button>
                        <button
                          type="button"
                          className={`${ui.button} ${ui.smallBtn}`}
                          disabled={busyId !== null || !canMoveDown(idx, activeStations.length)}
                          onClick={() => void onReorder(idx, 1)}
                        >
                          {i18n.t('action.moveDown')}
                        </button>
                        <button
                          type="button"
                          className={`${ui.button} ${ui.smallBtn}`}
                          disabled={busyId !== null}
                          onClick={() =>
                            setEditing({
                              id: station.id,
                              name: station.name,
                              version: station.version,
                            })
                          }
                        >
                          {i18n.t('action.edit')}
                        </button>
                        <button
                          type="button"
                          className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
                          disabled={busyId !== null}
                          onClick={() => void onArchive(station)}
                        >
                          {i18n.t('action.archive')}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
