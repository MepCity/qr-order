import { PRODUCT_ID_PATTERN, type LocalizedText } from '@qr/domain';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import { notFound } from '../errors.js';
import {
  MenuResource,
  menuTopColumns,
  type MenuCreateSpec,
  type MenuTopRow,
} from './menu-resource.js';
import { productReadiness, type ProductReadiness } from './menu-readiness.js';
import {
  createProductBody,
  parseSlug,
  productListQuery,
  putProductOptionGroupsBody,
  updateProductBody,
} from './menu-validation.js';
import type { Page } from './pagination.js';
import { parseIfMatch } from './preconditions.js';
import {
  readProductOptionGroups,
  replaceProductOptionGroups,
  type ProductOptionGroupDto,
} from './product-option-links.js';
import type { StaffDatabase } from './staff-database.js';
import { expectOneRow } from './staff-errors.js';
import { parseAdmin } from './validation.js';

export type { ProductOptionGroupDto } from './product-option-links.js';

export interface ProductDto {
  readonly id: string;
  readonly name: LocalizedText;
  readonly description: LocalizedText | null;
  readonly taxRateBp: number;
  readonly station: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

/** A product as GET returns it: with whether its option groups let a guest order it. */
export type ProductReadDto = ProductDto & ProductReadiness;

const withReadiness = async (
  db: PoolClient,
  items: readonly ProductDto[],
): Promise<ProductReadDto[]> => {
  const readiness = await productReadiness(
    db,
    items.map((item) => item.id),
  );
  return items.map((item) => ({
    ...item,
    ...(readiness.get(item.id) ?? { orderable: true, unsatisfiedGroupIds: [] }),
  }));
};

interface ProductRow extends MenuTopRow {
  id: string;
  name: LocalizedText;
  description: LocalizedText | null;
  tax_rate_bp: number;
  station: string;
}

const COLS = menuTopColumns('products');

const toDto = (row: ProductRow): ProductDto => ({
  id: row.id,
  name: row.name,
  description: row.description,
  taxRateBp: row.tax_rate_bp,
  station: row.station,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
});

type Updatable = 'name' | 'description' | 'tax_rate_bp' | 'station';

const creating: MenuCreateSpec<ProductRow, z.output<typeof createProductBody>> = {
  body: createProductBody,
  idOf: (input) => input.id,
  insert: async (db, tenantId, id, input) => {
    const { rows } = await db.query<ProductRow>(
      `INSERT INTO products (tenant_id, id, name, description, tax_rate_bp, station)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLS}`,
      [
        tenantId,
        id,
        JSON.stringify(input.name),
        input.description === null ? null : JSON.stringify(input.description),
        input.taxRateBp,
        input.station,
      ],
    );
    const created = rows[0];
    if (!created) throw new Error('product insert returned no row');
    return created;
  },
};

export class ProductsService {
  private readonly resource: MenuResource<ProductRow, ProductDto, Updatable>;

  constructor(db: StaffDatabase) {
    this.resource = new MenuResource(db, {
      table: 'products',
      resource: 'products',
      idKind: { type: 'slug', pattern: PRODUCT_ID_PATTERN },
      updatable: ['name', 'description', 'tax_rate_bp', 'station'],
      toDto,
    });
  }

  list(
    token: string | undefined,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<Page<ProductReadDto>> {
    return this.resource.read(token, correlation, async (db) => {
      const { q, ...query } = parseAdmin(productListQuery, rawQuery);
      const page = await this.resource.listPage(db, query, q);
      return { ...page, items: await withReadiness(db, page.items) };
    });
  }

  get(token: string | undefined, rawId: string, correlation?: string): Promise<ProductReadDto> {
    return this.resource.read(token, correlation, async (db) => {
      const row = await this.resource.findById(db, this.resource.parseId(rawId));
      if (!row) throw notFound('NOT_FOUND');
      const [product] = await withReadiness(db, [toDto(row)]);
      if (!product) throw new Error('product readiness returned no row');
      return product;
    });
  }

  create(
    token: string | undefined,
    rawBody: unknown,
    rawKey: string | undefined,
    correlation?: string,
  ): Promise<ProductDto> {
    return this.resource.create(token, rawBody, rawKey, creating, correlation);
  }

  update(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<ProductDto> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const id = parseSlug(rawId, PRODUCT_ID_PATTERN);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updateProductBody, rawBody);
      const changes: (readonly [Updatable, unknown])[] = [];
      if (input.name !== undefined) changes.push(['name', JSON.stringify(input.name)]);
      if (input.description !== undefined) {
        changes.push([
          'description',
          input.description === null ? null : JSON.stringify(input.description),
        ]);
      }
      if (input.taxRateBp !== undefined) changes.push(['tax_rate_bp', input.taxRateBp]);
      if (input.station !== undefined) changes.push(['station', input.station]);
      const updated = await this.resource.applyUpdate(db, tenantId, id, expectedVersion, changes);
      if (updated) return toDto(updated);
      const exists = (await db.query('SELECT 1 FROM products WHERE id = $1', [id])).rowCount === 1;
      expectOneRow(0, exists);
      throw new Error('product update returned no row');
    });
  }

  archive(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<ProductDto> {
    return this.resource.setArchived(token, rawId, ifMatch, true, correlation);
  }

  restore(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<ProductDto> {
    return this.resource.setArchived(token, rawId, ifMatch, false, correlation);
  }

  listOptionGroups(
    token: string | undefined,
    rawId: string,
    correlation?: string,
  ): Promise<{
    readonly productVersion: number;
    readonly items: readonly ProductOptionGroupDto[];
  }> {
    return this.resource.read(token, correlation, (db) =>
      readProductOptionGroups(db, parseSlug(rawId, PRODUCT_ID_PATTERN)),
    );
  }

  replaceOptionGroups(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<{
    readonly productVersion: number;
    readonly items: readonly ProductOptionGroupDto[];
  }> {
    return this.resource.write(token, correlation, (db, tenantId) => {
      const id = parseSlug(rawId, PRODUCT_ID_PATTERN);
      const expectedVersion = parseIfMatch(ifMatch);
      const { groupIds } = parseAdmin(putProductOptionGroupsBody, rawBody);
      return replaceProductOptionGroups(db, tenantId, id, expectedVersion, groupIds);
    });
  }
}
