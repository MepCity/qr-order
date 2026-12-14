import type { Currency } from '@qr/domain';
import { z } from 'zod';
import { ApiError, conflict, notFound } from '../errors.js';
import { columnsOf } from './archive.js';
import { paginationQueryFields, type Page } from './pagination.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { expectOneRow } from './staff-errors.js';
import { StructureResource, type CreateSpec, type StructureRow } from './structure-resource.js';
import { createBranchBody, parseAdmin, parseUuid, updateBranchBody } from './validation.js';

export interface BranchDto {
  readonly id: string;
  readonly brandId: string;
  readonly name: string;
  readonly currency: Currency;
  readonly timeZone: string;
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

interface BranchRow extends StructureRow {
  id: string;
  brand_id: string;
  name: string;
  currency: Currency;
  time_zone: string;
  locales: string[];
  default_locale: string;
}

const COLS = columnsOf('branches');

const listQuery = z.strictObject({
  brandId: z
    .uuid()
    .transform((value) => value.toLowerCase())
    .optional(),
  ...paginationQueryFields,
});

const sameStrings = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, i) => item === b[i]);

const toDto = (row: BranchRow): BranchDto => ({
  id: row.id,
  brandId: row.brand_id,
  name: row.name,
  currency: row.currency,
  timeZone: row.time_zone,
  locales: row.locales,
  defaultLocale: row.default_locale,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
});

type Updatable = 'name' | 'currency' | 'time_zone' | 'locales' | 'default_locale';

const creating: CreateSpec<BranchRow, z.output<typeof createBranchBody>> = {
  body: createBranchBody,
  sameAs: (row, input) =>
    row.brand_id === input.brandId &&
    row.name === input.name &&
    row.currency === input.currency &&
    row.time_zone === input.timeZone &&
    row.default_locale === input.defaultLocale &&
    sameStrings(row.locales, input.locales),
  insert: async (db, tenantId, id, input) => {
    if ((await db.query('SELECT 1 FROM brands WHERE id = $1', [input.brandId])).rowCount !== 1) {
      throw notFound('NOT_FOUND');
    }
    const { rows } = await db.query<BranchRow>(
      `INSERT INTO branches
         (tenant_id, id, brand_id, name, currency, time_zone, locales, default_locale)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLS}`,
      [
        tenantId,
        id,
        input.brandId,
        input.name,
        input.currency,
        input.timeZone,
        input.locales,
        input.defaultLocale,
      ],
    );
    const created = rows[0];
    if (!created) throw new Error('branch insert returned no row');
    return created;
  },
};

export class BranchesService {
  private readonly resource: StructureResource<
    BranchRow,
    BranchDto,
    z.output<typeof listQuery>,
    Updatable
  >;

  constructor(db: StaffDatabase) {
    this.resource = new StructureResource(db, {
      table: 'branches',
      resource: 'branches',
      listQuery,
      filters: (query) => [['brand_id', query.brandId]],
      updatable: ['name', 'currency', 'time_zone', 'locales', 'default_locale'],
      toDto,
    });
  }

  list(
    token: string | undefined,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<Page<BranchDto>> {
    return this.resource.list(token, rawQuery, correlation);
  }

  get(token: string | undefined, rawId: string, correlation?: string): Promise<BranchDto> {
    return this.resource.get(token, rawId, correlation);
  }

  create(
    token: string | undefined,
    rawBody: unknown,
    rawKey: string | undefined,
    correlation?: string,
  ): Promise<BranchDto> {
    return this.resource.create(token, rawBody, rawKey, creating, correlation);
  }

  update(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<BranchDto> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const id = parseUuid(rawId);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updateBranchBody, rawBody);
      // Lock the branch row before checking invariants; never lock visits after the branch.
      const existing = (
        await db.query<{
          brand_id: string;
          locales: string[];
          default_locale: string;
          version: number;
        }>(
          'SELECT brand_id, locales, default_locale, version FROM branches WHERE id = $1 FOR NO KEY UPDATE',
          [id],
        )
      ).rows[0];
      if (!existing) throw notFound('NOT_FOUND');
      if (existing.version !== expectedVersion) expectOneRow(0, true);
      if (input.brandId !== undefined && input.brandId !== existing.brand_id) {
        throw conflict('BRAND_FIXED');
      }
      const nextLocales = input.locales ?? existing.locales;
      const nextDefault = input.defaultLocale ?? existing.default_locale;
      if (!nextLocales.includes(nextDefault)) {
        throw new ApiError(400, 'INVALID_REQUEST', {
          fields: [{ field: 'defaultLocale', reason: 'must be one of locales' }],
        });
      }
      const fields: (readonly [Updatable, unknown])[] = [
        ['name', input.name],
        ['currency', input.currency],
        ['time_zone', input.timeZone],
        ['locales', input.locales],
        ['default_locale', input.defaultLocale],
      ];
      const changes = fields.filter(([, value]) => value !== undefined);
      if (changes.length === 0) {
        throw new ApiError(400, 'INVALID_REQUEST', {
          fields: [{ field: 'body', reason: 'at least one mutable field is required' }],
        });
      }
      const updated = await this.resource.applyUpdate(db, tenantId, id, expectedVersion, changes);
      expectOneRow(updated ? 1 : 0, true);
      if (!updated) throw new Error('branch update returned no row');
      return toDto(updated);
    });
  }

  archive(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<BranchDto> {
    return this.resource.setArchived(token, rawId, ifMatch, true, correlation);
  }

  restore(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<BranchDto> {
    return this.resource.setArchived(token, rawId, ifMatch, false, correlation);
  }
}
