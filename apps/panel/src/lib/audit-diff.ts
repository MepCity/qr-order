export type AuditAction = 'INSERT' | 'UPDATE' | 'DELETE';

export interface AuditActorDto {
  readonly id: string;
  readonly displayName: string | null;
}

export interface AuditEntryDto {
  readonly id: string;
  readonly occurredAt: string;
  readonly actor: AuditActorDto | null;
  readonly action: AuditAction;
  readonly entity: string;
  readonly entityId: string;
  readonly before: Readonly<Record<string, unknown>> | null;
  readonly after: Readonly<Record<string, unknown>> | null;
  readonly correlationId: string | null;
}

export interface AuditFieldChange {
  readonly field: string;
  readonly before: string | null;
  readonly after: string | null;
}

export interface AuditFilterDraft {
  readonly entity: string;
  readonly entityId: string;
  readonly actorId: string;
  readonly action: '' | AuditAction;
  readonly fromLocal: string;
  readonly toLocal: string;
}

export const AUDITED_ENTITIES = [
  'brands',
  'branches',
  'areas',
  'service_points',
  'qr_links',
  'settings',
  'products',
  'menus',
  'menu_sections',
  'menu_items',
  'menu_bindings',
  'option_groups',
  'option_choices',
  'product_option_groups',
  'menu_choice_overrides',
  'memberships',
  'invitations',
] as const;

export const EMPTY_AUDIT_FILTERS: AuditFilterDraft = {
  entity: '',
  entityId: '',
  actorId: '',
  action: '',
  fromLocal: '',
  toLocal: '',
};

export function formatAuditValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/** Extracts readable per-field changes from an audit entry's stored `before`/`after` objects. */
export function diffAuditEntry(entry: Pick<AuditEntryDto, 'before' | 'after'>): AuditFieldChange[] {
  const before = entry.before ?? {};
  const after = entry.after ?? {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const changes: AuditFieldChange[] = [];
  for (const field of keys) {
    const hasBefore = Object.hasOwn(before, field);
    const hasAfter = Object.hasOwn(after, field);
    const beforeVal = hasBefore ? formatAuditValue(before[field]) : null;
    const afterVal = hasAfter ? formatAuditValue(after[field]) : null;
    if (hasBefore && hasAfter && beforeVal === afterVal) continue;
    changes.push({ field, before: beforeVal, after: afterVal });
  }
  return changes;
}

/** Converts a `datetime-local` input value (or ISO string) into a UTC ISO-8601 string. */
export function localDateTimeToIso(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}

/** Converts audit filter inputs into query parameters for `GET /v1/admin/audit`. */
export function buildAuditParams(draft: AuditFilterDraft): Record<string, string | undefined> {
  return {
    entity: draft.entity || undefined,
    entityId: draft.entityId.trim() || undefined,
    actorId: draft.actorId.trim() || undefined,
    action: draft.action || undefined,
    from: localDateTimeToIso(draft.fromLocal),
    to: localDateTimeToIso(draft.toLocal),
  };
}
