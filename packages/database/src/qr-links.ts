import { randomUUID } from 'node:crypto';
import type { ClientBase } from 'pg';
import { generateQrToken, hashQrToken } from './qr-token.js';

/**
 * Issues a new QR link for a point and returns the token to print. Only its hash is stored; the
 * token cannot be recovered later. Must run inside the point's tenant context (withTenant).
 * Older links stay active until revoked, so a reprint can be rolled out table by table.
 */
export async function createQrLink(
  client: ClientBase,
  tenantId: string,
  pointId: string,
): Promise<{ id: string; token: string }> {
  const id = randomUUID();
  const token = generateQrToken();
  await client.query(
    'INSERT INTO qr_links (tenant_id, id, point_id, token_hash) VALUES ($1, $2, $3, $4)',
    [tenantId, id, pointId, hashQrToken(token)],
  );
  return { id, token };
}

/** Revokes one link. Returns false if it was unknown or already revoked. */
export async function revokeQrLink(client: ClientBase, linkId: string): Promise<boolean> {
  const { rowCount } = await client.query(
    'UPDATE qr_links SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL',
    [linkId],
  );
  return rowCount === 1;
}
