import { randomUUID } from 'node:crypto';
import { canonicalJson, OPTION_ID_PATTERN, type LocalizedText } from '@qr/domain';
import { conflict, notFound } from '../errors.js';
import { acquireCreateLock, idempotentResourceId, parseIdempotencyKey } from './idempotency.js';
import { MenuChildResource } from './menu-child-resource.js';
import { menuChildColumns, nextChildPosition } from './menu-child.js';
import {
  archivedQuery,
  createOptionChoiceBody,
  parseSlug,
  reorderChoicesBody,
  updateOptionChoiceBody,
} from './menu-validation.js';
import { archivedPredicate } from './pagination.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { parseAdmin } from './validation.js';

export interface OptionChoiceDto {
  readonly groupId: string;
  readonly id: string;
  readonly name: LocalizedText;
  readonly position: number;
  readonly priceDeltaMinor: number;
  readonly productId: string | null;
  readonly available: boolean;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

interface OptionChoiceRow {
  group_id: string;
  id: string;
  name: LocalizedText;
  position: number;
  price_delta_minor: number;
  product_id: string | null;
  available: boolean;
  version: number;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
}

const COLS = menuChildColumns('option_choices');
const UPDATABLE = ['name', 'position', 'price_delta_minor', 'product_id', 'available'] as const;
type Updatable = (typeof UPDATABLE)[number];

const toDto = (row: OptionChoiceRow): OptionChoiceDto => ({
  groupId: row.group_id,
  id: row.id,
  name: row.name,
  position: row.position,
  priceDeltaMinor: row.price_delta_minor,
  productId: row.product_id,
  available: row.available,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
});

export class OptionChoicesService {
  private readonly resource: MenuChildResource<OptionChoiceRow, OptionChoiceDto, Updatable>;

  constructor(db: StaffDatabase) {
    this.resource = new MenuChildResource(db, {
      table: 'option_choices',
      parentCol: 'group_id',
      idCol: 'id',
      parseParent: (raw) => parseSlug(raw, OPTION_ID_PATTERN, 'groupId'),
      parseId: (raw) => parseSlug(raw, OPTION_ID_PATTERN, 'choiceId'),
      updatable: UPDATABLE,
      toDto,
    });
  }

  list(
    token: string | undefined,
    rawGroupId: string,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<{ readonly items: readonly OptionChoiceDto[] }> {
    return this.resource.read(token, correlation, async (db) => {
      const groupId = parseSlug(rawGroupId, OPTION_ID_PATTERN, 'groupId');
      const { archived } = parseAdmin(archivedQuery, rawQuery);
      if ((await db.query('SELECT 1 FROM option_groups WHERE id = $1', [groupId])).rowCount !== 1) {
        throw notFound('NOT_FOUND');
      }
      const archivedSql = archivedPredicate(archived);
      const filter = archivedSql ? `AND ${archivedSql}` : '';
      const { rows } = await db.query<OptionChoiceRow>(
        `SELECT ${COLS} FROM option_choices WHERE group_id = $1 ${filter}
         ORDER BY position ASC, id ASC`,
        [groupId],
      );
      return { items: rows.map(toDto) };
    });
  }

  get(
    token: string | undefined,
    rawGroupId: string,
    rawChoiceId: string,
    correlation?: string,
  ): Promise<OptionChoiceDto> {
    return this.resource.get(token, rawGroupId, rawChoiceId, correlation);
  }

  create(
    token: string | undefined,
    rawGroupId: string,
    rawBody: unknown,
    rawKey: string | undefined,
    correlation?: string,
  ): Promise<OptionChoiceDto> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const groupId = parseSlug(rawGroupId, OPTION_ID_PATTERN, 'groupId');
      const input = parseAdmin(createOptionChoiceBody, rawBody);
      const key = parseIdempotencyKey(rawKey);
      const scope = `option-choices:${groupId}`;
      let id: string;
      if (key) {
        await acquireCreateLock(db, tenantId, scope, key);
        id = input.id ?? idempotentResourceId(tenantId, scope, key);
        const existing = (
          await db.query<OptionChoiceRow>(
            `SELECT ${COLS} FROM option_choices WHERE group_id = $1 AND id = $2`,
            [groupId, id],
          )
        ).rows[0];
        if (existing) {
          const same =
            existing.version === 1 &&
            existing.archived_at === null &&
            canonicalJson(existing.name) === canonicalJson(input.name) &&
            (input.position === undefined || existing.position === input.position) &&
            existing.price_delta_minor === input.priceDeltaMinor &&
            existing.product_id === input.productId &&
            existing.available === input.available;
          if (same) return toDto(existing);
          throw conflict('REQUEST_KEY_REUSED');
        }
      } else {
        id = input.id ?? randomUUID();
      }
      if (
        (await db.query('SELECT 1 FROM option_groups WHERE id = $1 FOR NO KEY UPDATE', [groupId]))
          .rowCount !== 1
      ) {
        throw notFound('NOT_FOUND');
      }
      if (
        input.productId !== null &&
        (await db.query('SELECT 1 FROM products WHERE id = $1 FOR SHARE', [input.productId]))
          .rowCount !== 1
      ) {
        throw notFound('NOT_FOUND');
      }
      const position = input.position ?? (await nextChildPosition(db, 'option_choices', groupId));
      const { rows } = await db.query<OptionChoiceRow>(
        `INSERT INTO option_choices
           (tenant_id, group_id, id, name, position, price_delta_minor, product_id, available)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLS}`,
        [
          tenantId,
          groupId,
          id,
          JSON.stringify(input.name),
          position,
          input.priceDeltaMinor,
          input.productId,
          input.available,
        ],
      );
      const created = rows[0];
      if (!created) throw new Error('option choice insert returned no row');
      return toDto(created);
    });
  }

  update(
    token: string | undefined,
    rawGroupId: string,
    rawChoiceId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<OptionChoiceDto> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const groupId = parseSlug(rawGroupId, OPTION_ID_PATTERN, 'groupId');
      const choiceId = parseSlug(rawChoiceId, OPTION_ID_PATTERN, 'choiceId');
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updateOptionChoiceBody, rawBody);
      if (
        input.productId !== undefined &&
        input.productId !== null &&
        (await db.query('SELECT 1 FROM products WHERE id = $1 FOR SHARE', [input.productId]))
          .rowCount !== 1
      ) {
        throw notFound('NOT_FOUND');
      }
      const changes: (readonly [Updatable, unknown])[] = [];
      if (input.name !== undefined) changes.push(['name', JSON.stringify(input.name)]);
      if (input.position !== undefined) changes.push(['position', input.position]);
      if (input.priceDeltaMinor !== undefined)
        changes.push(['price_delta_minor', input.priceDeltaMinor]);
      if (input.productId !== undefined) changes.push(['product_id', input.productId]);
      if (input.available !== undefined) changes.push(['available', input.available]);
      return this.resource.updateRow(db, tenantId, groupId, choiceId, expectedVersion, changes);
    });
  }

  archive(
    token: string | undefined,
    rawGroupId: string,
    rawChoiceId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<OptionChoiceDto> {
    return this.resource.setArchived(token, rawGroupId, rawChoiceId, ifMatch, true, correlation);
  }

  restore(
    token: string | undefined,
    rawGroupId: string,
    rawChoiceId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<OptionChoiceDto> {
    return this.resource.setArchived(token, rawGroupId, rawChoiceId, ifMatch, false, correlation);
  }

  reorder(
    token: string | undefined,
    rawGroupId: string,
    rawBody: unknown,
    correlation?: string,
  ): Promise<{ readonly items: readonly OptionChoiceDto[] }> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const groupId = parseSlug(rawGroupId, OPTION_ID_PATTERN, 'groupId');
      const { choiceIds } = parseAdmin(reorderChoicesBody, rawBody);
      if (
        (await db.query('SELECT 1 FROM option_groups WHERE id = $1 FOR SHARE', [groupId]))
          .rowCount !== 1
      ) {
        throw notFound('NOT_FOUND');
      }
      return this.resource.reorderRows(db, tenantId, groupId, choiceIds);
    });
  }
}
