import { canonicalJson, type LocalizedText, type ServicePointKind } from '@qr/domain';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ApiError, conflict, notFound } from '../errors.js';
import { columnsOf } from './archive.js';
import { paginationQueryFields, type Page } from './pagination.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { expectOneRow } from './staff-errors.js';
import { StructureResource, type CreateSpec, type StructureRow } from './structure-resource.js';
import { createPointBody, parseAdmin, parseUuid, updatePointBody } from './validation.js';

export interface PointDto {
  readonly id: string;
  readonly branchId: string;
  readonly areaId: string | null;
  readonly kind: ServicePointKind;
  readonly label: LocalizedText;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

interface PointRow extends StructureRow {
  id: string;
  branch_id: string;
  area_id: string | null;
  kind: ServicePointKind;
  label: LocalizedText;
}

const COLS = columnsOf('service_points');

const optionalUuid = z
  .uuid()
  .transform((value) => value.toLowerCase())
  .optional();

const listQuery = z.strictObject({
  branchId: optionalUuid,
  areaId: optionalUuid,
  ...paginationQueryFields,
});

const toDto = (row: PointRow): PointDto => ({
  id: row.id,
  branchId: row.branch_id,
  areaId: row.area_id,
  kind: row.kind,
  label: row.label,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
});

async function checkAreaInBranch(db: PoolClient, areaId: string, branchId: string): Promise<void> {
  const { rows } = await db.query<{ branch_id: string }>(
    'SELECT branch_id FROM areas WHERE id = $1',
    [areaId],
  );
  const area = rows[0];
  if (!area) throw notFound('NOT_FOUND');
  if (area.branch_id !== branchId) throw conflict('AREA_BRANCH_MISMATCH');
}

type Updatable = 'area_id' | 'kind' | 'label';

const creating: CreateSpec<PointRow, z.output<typeof createPointBody>> = {
  body: createPointBody,
  sameAs: (row, input) =>
    row.branch_id === input.branchId &&
    row.area_id === input.areaId &&
    row.kind === input.kind &&
    canonicalJson(row.label) === canonicalJson(input.label),
  insert: async (db, tenantId, id, input) => {
    if ((await db.query('SELECT 1 FROM branches WHERE id = $1', [input.branchId])).rowCount !== 1) {
      throw notFound('NOT_FOUND');
    }
    if (input.areaId !== null) await checkAreaInBranch(db, input.areaId, input.branchId);
    const { rows } = await db.query<PointRow>(
      `INSERT INTO service_points (tenant_id, id, branch_id, area_id, kind, label)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLS}`,
      [tenantId, id, input.branchId, input.areaId, input.kind, JSON.stringify(input.label)],
    );
    const created = rows[0];
    if (!created) throw new Error('service point insert returned no row');
    return created;
  },
};

export class PointsService {
  private readonly resource: StructureResource<
    PointRow,
    PointDto,
    z.output<typeof listQuery>,
    Updatable
  >;

  constructor(db: StaffDatabase) {
    this.resource = new StructureResource(db, {
      table: 'service_points',
      resource: 'points',
      listQuery,
      filters: (query) => [
        ['branch_id', query.branchId],
        ['area_id', query.areaId],
      ],
      updatable: ['area_id', 'kind', 'label'],
      toDto,
    });
  }

  list(
    token: string | undefined,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<Page<PointDto>> {
    return this.resource.list(token, rawQuery, correlation);
  }

  get(token: string | undefined, rawId: string, correlation?: string): Promise<PointDto> {
    return this.resource.get(token, rawId, correlation);
  }

  create(
    token: string | undefined,
    rawBody: unknown,
    rawKey: string | undefined,
    correlation?: string,
  ): Promise<PointDto> {
    return this.resource.create(token, rawBody, rawKey, creating, correlation);
  }

  update(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<PointDto> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const id = parseUuid(rawId);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updatePointBody, rawBody);
      const existing = (
        await db.query<{ branch_id: string; version: number }>(
          'SELECT branch_id, version FROM service_points WHERE id = $1 FOR NO KEY UPDATE',
          [id],
        )
      ).rows[0];
      if (!existing) throw notFound('NOT_FOUND');
      if (existing.version !== expectedVersion) expectOneRow(0, true);
      if (input.branchId !== undefined && input.branchId !== existing.branch_id) {
        throw conflict('BRANCH_FIXED');
      }
      if (input.areaId !== undefined && input.areaId !== null) {
        await checkAreaInBranch(db, input.areaId, existing.branch_id);
      }
      const changes: (readonly [Updatable, unknown])[] = [];
      if (input.areaId !== undefined) changes.push(['area_id', input.areaId]);
      if (input.kind !== undefined) changes.push(['kind', input.kind]);
      if (input.label !== undefined) changes.push(['label', JSON.stringify(input.label)]);
      if (changes.length === 0) {
        throw new ApiError(400, 'INVALID_REQUEST', {
          fields: [{ field: 'body', reason: 'at least one mutable field is required' }],
        });
      }
      const updated = await this.resource.applyUpdate(db, tenantId, id, expectedVersion, changes);
      expectOneRow(updated ? 1 : 0, true);
      if (!updated) throw new Error('service point update returned no row');
      return toDto(updated);
    });
  }

  archive(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<PointDto> {
    return this.resource.setArchived(token, rawId, ifMatch, true, correlation);
  }

  restore(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<PointDto> {
    return this.resource.setArchived(token, rawId, ifMatch, false, correlation);
  }
}
