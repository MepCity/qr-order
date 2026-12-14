import {
  checkSettingsWrite,
  parseSettingsDocument,
  type PaymentSettings,
  type ResolvedSettings,
  type SettingsDocument,
  type SettingsLayer,
  type SettingsLevel,
  type StoredSettingsLayer,
} from '@qr/domain';
import { ApiError, notFound, unprocessable } from '../errors.js';
import { chainPaymentSettings, pointSettings } from '../settings.js';
import { parseIfMatch } from './preconditions.js';
import { loadChainSettings, lockChainForWrite, resolveChainForRead } from './settings-chain.js';
import type { StaffDatabase } from './staff-database.js';
import { expectOneRow, requirePermission } from './staff-errors.js';
import { formatSettingsIssues, parseUuid } from './validation.js';

export type AdminSettingsScope = 'tenant' | 'branch' | 'area' | 'point';

const SCOPE_TO_LEVEL: Readonly<Record<string, SettingsLevel>> = {
  tenant: 'TENANT',
  branch: 'BRANCH',
  area: 'AREA',
  point: 'POINT',
};

/** Resolved settings with the node's online payment settings (`effective.payment.*`). */
export type AdminEffectiveSettings = ResolvedSettings & {
  readonly payment: ResolvedSettings['payment'] & PaymentSettings;
};

function withPayment(resolved: ResolvedSettings, payment: PaymentSettings): AdminEffectiveSettings {
  return { ...resolved, payment: { ...resolved.payment, ...payment } };
}

export interface AdminSettingsDto {
  readonly scope: AdminSettingsScope;
  readonly id: string;
  /** 0 when no document has been stored at this node yet; positive integer otherwise. */
  readonly version: number;
  readonly document: SettingsDocument;
  readonly effective: AdminEffectiveSettings;
  readonly effectiveVersion: string;
}

function parseScope(raw: string): { scope: AdminSettingsScope; level: SettingsLevel } {
  const level = Object.hasOwn(SCOPE_TO_LEVEL, raw) ? SCOPE_TO_LEVEL[raw] : undefined;
  if (!level) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field: 'scope', reason: 'must be one of tenant, branch, area, point' }],
    });
  }
  return { scope: raw as AdminSettingsScope, level };
}

export class SettingsService {
  constructor(private readonly db: StaffDatabase) {}

  get(
    token: string | undefined,
    rawScope: string,
    rawId: string,
    correlation?: string,
  ): Promise<AdminSettingsDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'catalog.read');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const { scope, level } = parseScope(rawScope);
      const id = parseUuid(rawId);
      const chain = await resolveChainForRead(db, level, id, tenantId);
      const { capabilities, rows } = await loadChainSettings(db, tenantId, chain);
      const own = rows.find((row) => row.scope_type === level && row.scope_id === id);
      const storedLayers: StoredSettingsLayer[] = rows.map((row) => ({
        level: row.scope_type,
        scopeId: row.scope_id,
        document: row.document,
      }));
      const resolved = pointSettings(storedLayers, capabilities);
      return {
        scope,
        id,
        version: own ? own.version : 0,
        document: own ? (own.document as SettingsDocument) : {},
        effective: withPayment(resolved.resolved, chainPaymentSettings(storedLayers)),
        effectiveVersion: resolved.version,
      };
    });
  }

  put(
    token: string | undefined,
    rawScope: string,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<AdminSettingsDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'settings.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const { scope, level } = parseScope(rawScope);
      const id = parseUuid(rawId);
      const expectedVersion = parseIfMatch(ifMatch, { allowZero: true });
      const parsed = parseSettingsDocument(rawBody);
      if (!parsed.ok) {
        throw new ApiError(400, 'INVALID_REQUEST', { fields: formatSettingsIssues(parsed.issues) });
      }
      const chain = await lockChainForWrite(db, level, id, tenantId);
      const { capabilities, rows } = await loadChainSettings(db, tenantId, chain);
      const own = rows.find((row) => row.scope_type === level && row.scope_id === id);
      const currentVersion = own ? own.version : 0;
      if (currentVersion !== expectedVersion) throw new ApiError(412, 'VERSION_MISMATCH');

      const ancestors: SettingsLayer[] = [];
      for (const row of rows) {
        if (row.scope_type === level && row.scope_id === id) continue;
        const ancestorParsed = parseSettingsDocument(row.document);
        if (!ancestorParsed.ok) {
          throw unprocessable('SETTINGS_POLICY_VIOLATION', {
            issues: [{ code: 'INVALID_DOCUMENT', issues: ancestorParsed.issues }],
          });
        }
        ancestors.push({
          level: row.scope_type,
          scopeId: row.scope_id,
          document: ancestorParsed.document,
        });
      }
      const issues = checkSettingsWrite({
        level,
        document: parsed.document,
        ancestors,
        capabilities,
      });
      if (issues.length > 0) {
        const invalid = issues.find((issue) => issue.code === 'INVALID_DOCUMENT');
        if (invalid && invalid.code === 'INVALID_DOCUMENT') {
          throw new ApiError(400, 'INVALID_REQUEST', {
            fields: formatSettingsIssues(invalid.issues),
          });
        }
        throw unprocessable('SETTINGS_POLICY_VIOLATION', { issues });
      }

      let savedVersion: number | undefined;
      if (!own) {
        const inserted = await db.query<{ version: number }>(
          `INSERT INTO settings (tenant_id, scope_type, scope_id, document)
           VALUES ($1, $2, $3, $4) RETURNING version`,
          [tenantId, level, id, JSON.stringify(parsed.document)],
        );
        savedVersion = inserted.rows[0]?.version;
      } else {
        const updated = await db.query<{ version: number }>(
          `UPDATE settings SET document = $1
           WHERE tenant_id = $2 AND scope_type = $3 AND scope_id = $4 AND version = $5
           RETURNING version`,
          [JSON.stringify(parsed.document), tenantId, level, id, expectedVersion],
        );
        expectOneRow(updated.rowCount, true);
        savedVersion = updated.rows[0]?.version;
      }
      if (savedVersion === undefined) throw new Error('settings write returned no row');
      const chainLayers = [...ancestors, { level, scopeId: id, document: parsed.document }];
      const resolved = pointSettings(chainLayers, capabilities);
      return {
        scope,
        id,
        version: savedVersion,
        document: parsed.document,
        effective: withPayment(resolved.resolved, chainPaymentSettings(chainLayers)),
        effectiveVersion: resolved.version,
      };
    });
  }
}
