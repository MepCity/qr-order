'use client';

import type { FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import {
  AUDITED_ENTITIES,
  EMPTY_AUDIT_FILTERS,
  type AuditAction,
  type AuditFilterDraft,
} from '../../lib/audit-diff';
import type { MemberDto } from '../../lib/types';
import { SelectField, TextField } from '../FormPrimitives';
import ui from '../ui.module.css';

const ACTIONS: readonly AuditAction[] = ['INSERT', 'UPDATE', 'DELETE'];

export function AuditFiltersForm({
  draft,
  members,
  onChange,
  onApply,
  onClear,
}: {
  draft: AuditFilterDraft;
  members: readonly MemberDto[];
  onChange: (next: AuditFilterDraft) => void;
  onApply: (e: FormEvent) => void;
  onClear: () => void;
}) {
  const { i18n } = useI18n();

  return (
    <form onSubmit={onApply} className={`${ui.card} ${ui.stack}`} noValidate>
      <div className={ui.row}>
        <SelectField
          id="audit-entity"
          label={i18n.t('audit.entity')}
          value={draft.entity}
          onChange={(entity) => onChange({ ...draft, entity })}
        >
          <option value="">{i18n.t('audit.entityAll')}</option>
          {AUDITED_ENTITIES.map((ent) => (
            <option key={ent} value={ent}>
              {ent}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="audit-action"
          label={i18n.t('audit.action')}
          value={draft.action}
          onChange={(action) => onChange({ ...draft, action: action as '' | AuditAction })}
        >
          <option value="">{i18n.t('audit.actionAll')}</option>
          {ACTIONS.map((act) => (
            <option key={act} value={act}>
              {i18n.t(`audit.action.${act}`)}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="audit-actor"
          label={i18n.t('audit.actor')}
          value={draft.actorId}
          onChange={(actorId) => onChange({ ...draft, actorId })}
        >
          <option value="">{i18n.t('audit.actorAll')}</option>
          {members.map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.displayName} ({m.email})
            </option>
          ))}
        </SelectField>
      </div>
      <div className={ui.row}>
        <TextField
          id="audit-entity-id"
          label={i18n.t('audit.entityId')}
          value={draft.entityId}
          onChange={(entityId) => onChange({ ...draft, entityId })}
        />
        <TextField
          id="audit-from"
          label={i18n.t('audit.from')}
          type="datetime-local"
          value={draft.fromLocal}
          onChange={(fromLocal) => onChange({ ...draft, fromLocal })}
        />
        <TextField
          id="audit-to"
          label={i18n.t('audit.to')}
          type="datetime-local"
          value={draft.toLocal}
          onChange={(toLocal) => onChange({ ...draft, toLocal })}
        />
      </div>
      <div className={ui.inlineActions}>
        <button
          type="submit"
          className={`${ui.button} ${ui.primary}`}
          data-testid="audit-filter-submit"
        >
          {i18n.t('audit.applyFilters')}
        </button>
        <button
          type="button"
          className={ui.button}
          onClick={() => {
            onChange(EMPTY_AUDIT_FILTERS);
            onClear();
          }}
          data-testid="audit-filter-clear"
        >
          {i18n.t('action.clearFilters')}
        </button>
      </div>
    </form>
  );
}
