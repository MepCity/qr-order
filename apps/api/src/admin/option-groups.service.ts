import { canonicalJson, OPTION_ID_PATTERN, type LocalizedText } from '@qr/domain';
import type { z } from 'zod';
import { ApiError, notFound } from '../errors.js';
import {
  MenuResource,
  menuTopColumns,
  type MenuCreateSpec,
  type MenuTopRow,
} from './menu-resource.js';
import { createOptionGroupBody, parseSlug, updateOptionGroupBody } from './menu-validation.js';
import type { Page } from './pagination.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { expectOneRow } from './staff-errors.js';
import { parseAdmin } from './validation.js';

export interface OptionGroupDto {
  readonly id: string;
  readonly name: LocalizedText;
  readonly min: number;
  readonly max: number;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

interface OptionGroupRow extends MenuTopRow {
  id: string;
  name: LocalizedText;
  min_select: number;
  max_select: number;
}

const COLS = menuTopColumns('option_groups');

const toDto = (row: OptionGroupRow): OptionGroupDto => ({
  id: row.id,
  name: row.name,
  min: row.min_select,
  max: row.max_select,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
});

type Updatable = 'name' | 'min_select' | 'max_select';

const creating: MenuCreateSpec<OptionGroupRow, z.output<typeof createOptionGroupBody>> = {
  body: createOptionGroupBody,
  idOf: (input) => input.id,
  sameAs: (row, input) =>
    canonicalJson(row.name) === canonicalJson(input.name) &&
    row.min_select === input.min &&
    row.max_select === input.max,
  insert: async (db, tenantId, id, input) => {
    const { rows } = await db.query<OptionGroupRow>(
      `INSERT INTO option_groups (tenant_id, id, name, min_select, max_select)
       VALUES ($1, $2, $3, $4, $5) RETURNING ${COLS}`,
      [tenantId, id, JSON.stringify(input.name), input.min, input.max],
    );
    const created = rows[0];
    if (!created) throw new Error('option group insert returned no row');
    return created;
  },
};

export class OptionGroupsService {
  private readonly resource: MenuResource<OptionGroupRow, OptionGroupDto, Updatable>;

  constructor(db: StaffDatabase) {
    this.resource = new MenuResource(db, {
      table: 'option_groups',
      resource: 'option-groups',
      idKind: { type: 'slug', pattern: OPTION_ID_PATTERN },
      updatable: ['name', 'min_select', 'max_select'],
      toDto,
    });
  }

  list(
    token: string | undefined,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<Page<OptionGroupDto>> {
    return this.resource.list(token, rawQuery, correlation);
  }

  get(token: string | undefined, rawId: string, correlation?: string): Promise<OptionGroupDto> {
    return this.resource.get(token, rawId, correlation);
  }

  create(
    token: string | undefined,
    rawBody: unknown,
    rawKey: string | undefined,
    correlation?: string,
  ): Promise<OptionGroupDto> {
    return this.resource.create(token, rawBody, rawKey, creating, correlation);
  }

  update(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<OptionGroupDto> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const id = parseSlug(rawId, OPTION_ID_PATTERN);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updateOptionGroupBody, rawBody);
      const existing = (
        await db.query<{ min_select: number; max_select: number; version: number }>(
          'SELECT min_select, max_select, version FROM option_groups WHERE id = $1 FOR NO KEY UPDATE',
          [id],
        )
      ).rows[0];
      if (!existing) throw notFound('NOT_FOUND');
      if (existing.version !== expectedVersion) expectOneRow(0, true);
      const nextMin = input.min ?? existing.min_select;
      const nextMax = input.max ?? existing.max_select;
      if (nextMax < Math.max(nextMin, 1)) {
        throw new ApiError(400, 'INVALID_REQUEST', {
          fields: [{ field: 'max', reason: 'must be at least max(min, 1)' }],
        });
      }
      const changes: (readonly [Updatable, unknown])[] = [];
      if (input.name !== undefined) changes.push(['name', JSON.stringify(input.name)]);
      if (input.min !== undefined) changes.push(['min_select', input.min]);
      if (input.max !== undefined) changes.push(['max_select', input.max]);
      const updated = await this.resource.applyUpdate(db, tenantId, id, expectedVersion, changes);
      expectOneRow(updated ? 1 : 0, true);
      if (!updated) throw new Error('option group update returned no row');
      return toDto(updated);
    });
  }

  archive(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<OptionGroupDto> {
    return this.resource.setArchived(token, rawId, ifMatch, true, correlation);
  }

  restore(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<OptionGroupDto> {
    return this.resource.setArchived(token, rawId, ifMatch, false, correlation);
  }
}
