import { z } from 'zod';
import { columnsOf } from './archive.js';
import { paginationQueryFields, type Page } from './pagination.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { expectOneRow } from './staff-errors.js';
import { StructureResource, type CreateSpec, type StructureRow } from './structure-resource.js';
import { createBrandBody, parseAdmin, parseUuid, updateBrandBody } from './validation.js';

export interface BrandDto {
  readonly id: string;
  readonly name: string;
  readonly theme: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

interface BrandRow extends StructureRow {
  id: string;
  name: string;
  theme: string;
}

const COLS = columnsOf('brands');

const listQuery = z.strictObject({ ...paginationQueryFields });

const toDto = (row: BrandRow): BrandDto => ({
  id: row.id,
  name: row.name,
  theme: row.theme,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
});

const creating: CreateSpec<BrandRow, z.output<typeof createBrandBody>> = {
  body: createBrandBody,
  sameAs: (row, input) => row.name === input.name && row.theme === input.theme,
  insert: async (db, tenantId, id, input) => {
    const { rows } = await db.query<BrandRow>(
      `INSERT INTO brands (tenant_id, id, name, theme) VALUES ($1, $2, $3, $4) RETURNING ${COLS}`,
      [tenantId, id, input.name, input.theme],
    );
    const created = rows[0];
    if (!created) throw new Error('brand insert returned no row');
    return created;
  },
};

export class BrandsService {
  private readonly resource: StructureResource<
    BrandRow,
    BrandDto,
    z.output<typeof listQuery>,
    'name' | 'theme'
  >;

  constructor(db: StaffDatabase) {
    this.resource = new StructureResource(db, {
      table: 'brands',
      resource: 'brands',
      listQuery,
      filters: () => [],
      updatable: ['name', 'theme'],
      toDto,
    });
  }

  list(
    token: string | undefined,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<Page<BrandDto>> {
    return this.resource.list(token, rawQuery, correlation);
  }

  get(token: string | undefined, rawId: string, correlation?: string): Promise<BrandDto> {
    return this.resource.get(token, rawId, correlation);
  }

  create(
    token: string | undefined,
    rawBody: unknown,
    rawKey: string | undefined,
    correlation?: string,
  ): Promise<BrandDto> {
    return this.resource.create(token, rawBody, rawKey, creating, correlation);
  }

  update(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<BrandDto> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const id = parseUuid(rawId);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updateBrandBody, rawBody);
      const changes: (readonly ['name' | 'theme', unknown])[] = [];
      if (input.name !== undefined) changes.push(['name', input.name]);
      if (input.theme !== undefined) changes.push(['theme', input.theme]);
      const updated = await this.resource.applyUpdate(db, tenantId, id, expectedVersion, changes);
      if (updated) return toDto(updated);
      const exists = (await db.query('SELECT 1 FROM brands WHERE id = $1', [id])).rowCount === 1;
      expectOneRow(0, exists);
      throw new Error('brand update returned no row');
    });
  }

  archive(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<BrandDto> {
    return this.resource.setArchived(token, rawId, ifMatch, true, correlation);
  }

  restore(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<BrandDto> {
    return this.resource.setArchived(token, rawId, ifMatch, false, correlation);
  }
}
