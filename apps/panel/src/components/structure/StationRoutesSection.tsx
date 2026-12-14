'use client';

import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import type { StationDto, StationRouteDto } from '../../lib/ops-types';
import type { AreaDto } from '../../lib/types';
import ui from '../ui.module.css';

export function StationRoutesSection({
  branchId,
  areas,
  stations,
  routes,
  canWrite,
  onChanged,
  onError,
}: {
  readonly branchId: string;
  readonly areas: readonly AreaDto[];
  readonly stations: readonly StationDto[];
  readonly routes: readonly StationRouteDto[];
  readonly canWrite: boolean;
  readonly onChanged: () => Promise<void>;
  readonly onError: (error: unknown) => void;
}) {
  const { i18n } = useI18n();
  const activeStations = stations.filter((s) => s.archivedAt === null);
  const [areaId, setAreaId] = useState('');
  const [routingKey, setRoutingKey] = useState('');
  const [stationId, setStationId] = useState(activeStations[0]?.id ?? '');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const effectiveStationId = activeStations.some((s) => s.id === stationId)
    ? stationId
    : (activeStations[0]?.id ?? '');

  const areaName = (id: string | null) =>
    id === null ? i18n.t('stations.allAreas') : (areas.find((a) => a.id === id)?.name ?? id);
  const stationName = (id: string) => stations.find((s) => s.id === id)?.name ?? id;

  const saveRoute = async (e: FormEvent) => {
    e.preventDefault();
    if (!canWrite || !effectiveStationId || busyKey) return;
    setBusyKey('save');
    onError(undefined);
    try {
      const key = routingKey.trim().toUpperCase();
      await apiRequest(`/branches/${branchId}/station-routes`, {
        method: 'PUT',
        body: {
          areaId: areaId || null,
          routingKey: key || null,
          stationId: effectiveStationId,
        },
      });
      setRoutingKey('');
      await onChanged();
    } catch (err) {
      onError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const deleteRoute = async (route: StationRouteDto) => {
    if (!canWrite || busyKey) return;
    setBusyKey(route.id);
    onError(undefined);
    try {
      const params = new URLSearchParams();
      if (route.areaId) params.set('areaId', route.areaId);
      if (route.routingKey) params.set('routingKey', route.routingKey);
      const qs = params.toString();
      await apiRequest(`/branches/${branchId}/station-routes${qs ? `?${qs}` : ''}`, {
        method: 'DELETE',
      });
      await onChanged();
    } catch (err) {
      onError(err);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section className={`${ui.card} ${ui.stack}`} data-testid="station-routes-section">
      <h2 className={ui.sectionTitle}>{i18n.t('stations.routes')}</h2>
      {canWrite && activeStations.length > 0 && (
        <form onSubmit={(e) => void saveRoute(e)} className={ui.row}>
          <div className={ui.field}>
            <label htmlFor="route-area">{i18n.t('stations.area')}</label>
            <select
              id="route-area"
              className={ui.select}
              value={areaId}
              disabled={busyKey !== null}
              onChange={(e) => setAreaId(e.target.value)}
              data-testid="route-area-select"
            >
              <option value="">{i18n.t('stations.allAreas')}</option>
              {areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div className={ui.field}>
            <label htmlFor="route-key">{i18n.t('stations.routingKey')}</label>
            <input
              id="route-key"
              type="text"
              className={ui.input}
              value={routingKey}
              disabled={busyKey !== null}
              placeholder={i18n.t('stations.routingKeyHint')}
              onChange={(e) => setRoutingKey(e.target.value)}
              data-testid="route-key-input"
            />
          </div>
          <div className={ui.field}>
            <label htmlFor="route-station">{i18n.t('stations.targetStation')}</label>
            <select
              id="route-station"
              className={ui.select}
              value={effectiveStationId}
              disabled={busyKey !== null}
              onChange={(e) => setStationId(e.target.value)}
              data-testid="route-station-select"
            >
              {activeStations.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            className={`${ui.button} ${ui.primary}`}
            disabled={busyKey !== null || !effectiveStationId}
            data-testid="save-route-btn"
          >
            {i18n.t('stations.saveRoute')}
          </button>
        </form>
      )}

      <div className={ui.tableWrap}>
        <table className={ui.table}>
          <thead>
            <tr>
              <th>{i18n.t('stations.area')}</th>
              <th>{i18n.t('stations.routingKey')}</th>
              <th>{i18n.t('stations.targetStation')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {routes.map((route) => {
              const isDefault = route.areaId === null && route.routingKey === null;
              return (
                <tr key={route.id} data-testid={`route-row-${route.routingKey ?? 'default'}`}>
                  <td>{areaName(route.areaId)}</td>
                  <td>
                    {route.routingKey ?? i18n.t('stations.anyKey')}{' '}
                    {isDefault && (
                      <span className={ui.badge}>{i18n.t('stations.defaultRoute')}</span>
                    )}
                  </td>
                  <td>{stationName(route.stationId)}</td>
                  <td>
                    {canWrite && !isDefault && (
                      <button
                        type="button"
                        className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
                        disabled={busyKey === route.id}
                        onClick={() => void deleteRoute(route)}
                        data-testid={`delete-route-${route.id}`}
                      >
                        {i18n.t('action.delete')}
                      </button>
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
