import { z } from 'zod';
import { ApiError, conflict, notFound } from '../errors.js';
import { columnsOf } from './archive.js';
import { paginationQueryFields, type Page } from './pagination.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { expectOneRow } from './staff-errors.js';
import { StructureResource, type CreateSpec, type StructureRow } from './structure-resource.js';
import { createAreaBody, parseAdmin, parseUuid, updateAreaBody } from './validation.js';

export interface AreaDto {
  readonly id: string;
  readonly branchId: string;
  readonly name: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

interface AreaRow extends StructureRow {
  id: string;
  branch_id: string;
  name: string;
}

const COLS = columnsOf('areas');

const listQuery = z.strictObject({
  branchId: z
    .uuid()
    .transform((value) => value.toLowerCase())
    .optional(),
  ...paginationQueryFields,
});

const toDto = (row: AreaRow): AreaDto => ({
  id: row.id,
  branchId: row.branch_id,
  name: row.name,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
});

const creating: CreateSpec<AreaRow, z.output<typeof createAreaBody>> = {
  body: createAreaBody,
  sameAs: (row, input) => row.branch_id === input.branchId && row.name === input.name,
  insert: async (db, tenantId, id, input) => {
    if ((await db.query('SELECT 1 FROM branches WHERE id = $1', [input.branchId])).rowCount !== 1) {
      throw notFound('NOT_FOUND');
    }
    const { rows } = await db.query<AreaRow>(
      `INSERT INTO areas (tenant_id, id, branch_id, name) VALUES ($1, $2, $3, $4) RETURNING ${COLS}`,
      [tenantId, id, input.branchId, input.name],
    );
    const created = rows[0];
    if (!created) throw new Error('area insert returned no row');
    return created;
  },
};

export class AreasService {
  private readonly resource: StructureResource<
    AreaRow,
    AreaDto,
    z.output<typeof listQuery>,
    'name'
  >;

  constructor(db: StaffDatabase) {
    this.resource = new StructureResource(db, {
      table: 'areas',
      resource: 'areas',
      listQuery,
      filters: (query) => [['branch_id', query.branchId]],
      updatable: ['name'],
      toDto,
    });
  }

  list(token: string | undefined, rawQuery: unknown, correlation?: string): Promise<Page<AreaDto>> {
    return this.resource.list(token, rawQuery, correlation);
  }

  get(token: string | undefined, rawId: string, correlation?: string): Promise<AreaDto> {
    return this.resource.get(token, rawId, correlation);
  }

  create(
    token: string | undefined,
    rawBody: unknown,
    rawKey: string | undefined,
    correlation?: string,
  ): Promise<AreaDto> {
    return this.resource.create(token, rawBody, rawKey, creating, correlation);
  }

  update(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<AreaDto> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const id = parseUuid(rawId);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updateAreaBody, rawBody);
      const existing = (
        await db.query<{ branch_id: string; version: number }>(
          'SELECT branch_id, version FROM areas WHERE id = $1 FOR NO KEY UPDATE',
          [id],
        )
      ).rows[0];
      if (!existing) throw notFound('NOT_FOUND');
      if (existing.version !== expectedVersion) expectOneRow(0, true);
      if (input.branchId !== undefined && input.branchId !== existing.branch_id) {
        throw conflict('BRANCH_FIXED');
      }
      if (input.name === undefined) {
        throw new ApiError(400, 'INVALID_REQUEST', {
          fields: [{ field: 'body', reason: 'at least one mutable field is required' }],
        });
      }
      const updated = await this.resource.applyUpdate(db, tenantId, id, expectedVersion, [
        ['name', input.name],
      ]);
      expectOneRow(updated ? 1 : 0, true);
      if (!updated) throw new Error('area update returned no row');
      return toDto(updated);
    });
  }

  archive(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<AreaDto> {
    return this.resource.setArchived(token, rawId, ifMatch, true, correlation);
  }

  restore(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<AreaDto> {
    return this.resource.setArchived(token, rawId, ifMatch, false, correlation);
  }
}
