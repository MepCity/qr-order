import { randomUUID } from 'node:crypto';
import { generateQrToken, hashQrToken } from '@qr/database';
import { conflict, notFound } from '../errors.js';
import { beginCreate, parseIdempotencyKey } from './idempotency.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { expectOneRow, requirePermission } from './staff-errors.js';
import { parseUuid } from './validation.js';

export type QrLinkState = 'ACTIVE' | 'REVOKED';

export interface QrLinkDto {
  readonly id: string;
  readonly pointId: string;
  readonly state: QrLinkState;
  readonly createdAt: string;
  readonly revokedAt: string | null;
  readonly version: number;
}

export type CreatedQrLinkDto =
  | (QrLinkDto & {
      /** Raw 128-bit base64url token, returned once on creation and never stored or shown again. */
      readonly token: string;
      readonly tokenShown: true;
    })
  | (QrLinkDto & {
      /** Idempotent replay: the raw token is never returned a second time. */
      readonly tokenShown: false;
    });

interface QrLinkRow {
  id: string;
  point_id: string;
  version: number;
  created_at: Date;
  revoked_at: Date | null;
}

const COLS = 'id, point_id, version, created_at, revoked_at';

const toDto = (row: QrLinkRow): QrLinkDto => ({
  id: row.id,
  pointId: row.point_id,
  state: row.revoked_at ? 'REVOKED' : 'ACTIVE',
  createdAt: row.created_at.toISOString(),
  revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
  version: row.version,
});

export class QrLinksService {
  constructor(private readonly db: StaffDatabase) {}

  list(
    token: string | undefined,
    rawPointId: string,
    correlation?: string,
  ): Promise<{ readonly items: readonly QrLinkDto[] }> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'catalog.read');
      const pointId = parseUuid(rawPointId);
      if (
        (await db.query('SELECT 1 FROM service_points WHERE id = $1', [pointId])).rowCount !== 1
      ) {
        throw notFound('NOT_FOUND');
      }
      const { rows } = await db.query<QrLinkRow>(
        `SELECT ${COLS} FROM qr_links WHERE point_id = $1 ORDER BY created_at ASC, id ASC`,
        [pointId],
      );
      return { items: rows.map(toDto) };
    });
  }

  create(
    token: string | undefined,
    rawPointId: string,
    rawKey?: string,
    correlation?: string,
  ): Promise<CreatedQrLinkDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const pointId = parseUuid(rawPointId);
      const key = parseIdempotencyKey(rawKey);
      const request = await beginCreate(db, tenantId, 'qr-links', key, {
        params: { pointId },
        body: null,
      });
      if (request.replay !== undefined) {
        const { rows } = await db.query<QrLinkRow>(`SELECT ${COLS} FROM qr_links WHERE id = $1`, [
          request.replay,
        ]);
        const replayed = rows[0];
        if (!replayed) throw notFound('NOT_FOUND');
        return { ...toDto(replayed), tokenShown: false };
      }
      if (
        (await db.query('SELECT 1 FROM service_points WHERE id = $1', [pointId])).rowCount !== 1
      ) {
        throw notFound('NOT_FOUND');
      }
      const id = randomUUID();
      const rawToken = generateQrToken();
      const { rows } = await db.query<QrLinkRow>(
        `INSERT INTO qr_links (tenant_id, id, point_id, token_hash)
         VALUES ($1, $2, $3, $4) RETURNING ${COLS}`,
        [tenantId, id, pointId, hashQrToken(rawToken)],
      );
      const created = rows[0];
      if (!created) throw new Error('qr link insert returned no row');
      await request.record(id);
      return { ...toDto(created), token: rawToken, tokenShown: true };
    });
  }

  revoke(
    token: string | undefined,
    rawLinkId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<QrLinkDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const id = parseUuid(rawLinkId);
      const expectedVersion = parseIfMatch(ifMatch);
      const { rows, rowCount } = await db.query<QrLinkRow>(
        `UPDATE qr_links SET revoked_at = greatest(now(), created_at)
         WHERE tenant_id = $1 AND id = $2 AND version = $3 AND revoked_at IS NULL
         RETURNING ${COLS}`,
        [tenantId, id, expectedVersion],
      );
      if (rowCount === 1 && rows[0]) return toDto(rows[0]);
      const current = (
        await db.query<{ version: number; revoked_at: Date | null }>(
          'SELECT version, revoked_at FROM qr_links WHERE id = $1',
          [id],
        )
      ).rows[0];
      if (!current) throw notFound('NOT_FOUND');
      if (current.version !== expectedVersion) expectOneRow(0, true);
      throw conflict('CONFLICT');
    });
  }
}
