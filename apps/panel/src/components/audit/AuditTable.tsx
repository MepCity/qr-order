'use client';

import { useI18n } from '../../i18n/context';
import { diffAuditEntry, type AuditEntryDto } from '../../lib/audit-diff';
import ui from '../ui.module.css';

export function AuditTable({ entries }: { entries: readonly AuditEntryDto[] }) {
  const { i18n } = useI18n();

  return (
    <div className={`${ui.card} ${ui.tableWrap}`}>
      <table className={ui.table} data-testid="audit-table">
        <thead>
          <tr>
            <th>{i18n.t('audit.occurredAt')}</th>
            <th>{i18n.t('audit.actor')}</th>
            <th>{i18n.t('audit.action')}</th>
            <th>{i18n.t('audit.entity')}</th>
            <th>{i18n.t('audit.changes')}</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => {
            const changes = diffAuditEntry(entry);
            return (
              <tr key={entry.id} data-testid={`audit-row-${entry.id}`}>
                <td>{i18n.dateTime(entry.occurredAt)}</td>
                <td>
                  {entry.actor === null ? (
                    <span className={ui.muted}>{i18n.t('audit.actorSystem')}</span>
                  ) : (
                    <>
                      <strong>{entry.actor.displayName ?? entry.actor.id.slice(0, 8)}</strong>
                      <div className={ui.muted}>{entry.actor.id.slice(0, 8)}</div>
                    </>
                  )}
                </td>
                <td>
                  <span className={ui.badge}>{i18n.t(`audit.action.${entry.action}`)}</span>
                </td>
                <td>
                  <strong>{entry.entity}</strong>
                  <div className={ui.muted}>{entry.entityId}</div>
                </td>
                <td>
                  {changes.length === 0 ? (
                    <span className={ui.muted}>{i18n.t('audit.noChanges')}</span>
                  ) : (
                    <div className={ui.stack}>
                      {changes.map((c) => (
                        <div key={c.field}>
                          <strong>{c.field}:</strong>{' '}
                          {c.before !== null && c.after !== null
                            ? `${c.before} → ${c.after}`
                            : c.after !== null
                              ? c.after
                              : (c.before ?? '—')}
                        </div>
                      ))}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
