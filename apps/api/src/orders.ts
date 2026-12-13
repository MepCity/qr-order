import { randomUUID, randomBytes } from 'node:crypto';
import { localize, priceLine, snapshotPayment, sumCents } from '@qr/domain';
import type { PoolClient } from 'pg';
import { issueCode, reviewBasket } from './basket-review.js';
import { ApiError, conflict, notFound, unauthorized, unprocessable } from './errors.js';
import { fingerprint } from './fingerprint.js';
import { sha256Hex } from './hash.js';
import { boundMenuId, lockMenuItems } from './menu.repository.js';
import { lockPointChain, type Point } from './point.repository.js';
import type { Basket } from './requests.js';
import { orderingStatus, pointSettings } from './settings.js';
import { loadSettingsChain } from './settings.repository.js';
import { lockOpenVisit, openVisitId, visitSpend } from './visits.repository.js';

/** rounds.total_minor is bigint, but line arithmetic and receipts use 32-bit integers. */
const MAX_ROUND_TOTAL_MINOR = 2147483647;

interface Guest {
  id: string;
  visit_id: string;
}

export async function openGuest(db: PoolClient, p: Point) {
  const settings = pointSettings(await loadSettingsChain(db, p), p.capabilities);
  // No row lock: if the visit closes concurrently the new token is simply never valid.
  const visitId = await openVisitId(db, p);
  const status = orderingStatus({
    settings,
    timeZone: p.branch.timeZone,
    hasMenu: (await boundMenuId(db, p)) !== null,
    hasOpenVisit: visitId !== null,
    at: new Date(),
  });
  if (!visitId) throw conflict('POINT_CLOSED');
  if (!status.open) throw conflict('ORDERING_CLOSED', { reason: status.reason });
  const token = randomBytes(32).toString('hex');
  const result = await db.query<{ expires_at: Date }>(
    `INSERT INTO guests (tenant_id, id, visit_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, now() + interval '4 hours') RETURNING expires_at`,
    [p.tenantId, randomUUID(), visitId, sha256Hex(token)],
  );
  return { token, expiresAt: result.rows[0]?.expires_at };
}

export async function guestAt(db: PoolClient, p: Point, auth?: string): Promise<Guest> {
  if (!auth?.match(/^Bearer [a-f0-9]{64}$/)) throw unauthorized('SESSION_REQUIRED');
  const { rows } = await db.query<Guest>(
    `SELECT g.id, g.visit_id FROM guests g
     JOIN visits v ON (g.tenant_id, g.visit_id) = (v.tenant_id, v.id)
     WHERE g.token_hash = $1 AND g.expires_at > now() AND v.point_id = $2 AND v.closed_at IS NULL`,
    [sha256Hex(auth.slice(7)), p.id],
  );
  if (!rows[0]) throw unauthorized('SESSION_INVALID');
  return rows[0];
}

interface ReceiptHead {
  id: string;
  state: string;
  note: string;
  policy: unknown;
  totalMinor: number;
}
interface ReceiptLine {
  productId: string;
  name: string;
  quantity: number;
  unitMinor: number;
  note: string;
}

export async function receipt(
  db: PoolClient,
  g: Guest,
  id: string,
): Promise<ReceiptHead & { items: ReceiptLine[] }> {
  const head = await db.query<ReceiptHead>(
    `SELECT id, state, note, policy, total_minor::int AS "totalMinor"
     FROM rounds WHERE guest_id = $1 AND id = $2`,
    [g.id, id],
  );
  const [round] = head.rows;
  if (!round) throw notFound('ORDER_NOT_FOUND');
  const lines = await db.query<ReceiptLine>(
    `SELECT product_id AS "productId", name, quantity, unit_minor AS "unitMinor", note
     FROM lines WHERE round_id = $1 ORDER BY position`,
    [id],
  );
  return { ...round, items: lines.rows };
}

/** Advisory lock key serialising one guest's attempts with one Idempotency-Key. */
export const roundLockKey = (guestId: string, key: string) => guestId + key;

const hasNotes = (input: Basket) => input.note !== '' || input.items.some((i) => i.note !== '');

export async function place(db: PoolClient, p: Point, g: Guest, key: string, input: Basket) {
  // Never queue on a key: a concurrent attempt answers at once and the client retries later.
  // A retry must replay the original snapshot even if pricing or settings have since changed.
  const lock = await db.query<{ acquired: boolean }>(
    'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired',
    [roundLockKey(g.id, key)],
  );
  if (!lock.rows[0]?.acquired) throw new ApiError(409, 'IN_PROGRESS', undefined, 1);
  const hash = fingerprint(input);
  const prior = (
    await db.query<{ id: string; fingerprint: string }>(
      'SELECT id, fingerprint FROM rounds WHERE guest_id = $1 AND request_key = $2',
      [g.id, key],
    )
  ).rows[0];
  if (prior) {
    if (hash !== prior.fingerprint) throw conflict('REQUEST_KEY_REUSED');
    return receipt(db, g, prior.id);
  }

  // Locks first, then reads: everything below is what stays true until commit.
  const capabilities = await lockPointChain(db, p);
  const settings = pointSettings(await loadSettingsChain(db, p), capabilities);
  const { resolved } = settings;
  const limit = resolved.ordering.spendLimitMinor;
  if (!(await lockOpenVisit(db, p, g.visit_id, limit !== null)))
    throw unauthorized('SESSION_INVALID');
  const menuId = await boundMenuId(db, p);
  const status = orderingStatus({
    settings,
    timeZone: p.branch.timeZone,
    hasMenu: menuId !== null,
    hasOpenVisit: true,
    at: new Date(),
  });
  if (!status.open || !menuId)
    throw conflict('ORDERING_CLOSED', { reason: status.open ? 'NO_MENU' : status.reason });
  if (settings.version !== input.policyVersion) throw conflict('POLICY_CHANGED');
  if (!resolved.payment.methods.includes(input.payment)) throw conflict('METHOD_UNAVAILABLE');
  if (!resolved.ordering.notes && hasNotes(input)) throw unprocessable('NOTES_DISABLED');
  const snapshot = snapshotPayment(
    { methods: resolved.payment.methods, version: settings.version },
    input.payment,
    new Date(),
  );

  const products = await lockMenuItems(
    db,
    menuId,
    input.items.map((i) => i.productId),
  );
  const issues = reviewBasket(input.items, products);
  if (issues.length) throw conflict(issueCode(issues), { items: issues });

  const { defaultLocale } = p.branch;
  const lines = input.items.map((item, position) => {
    const product = products.get(item.productId);
    if (!product) throw new Error('Reviewed basket lost a product');
    const line = priceLine({
      unitPriceCents: product.price_minor,
      quantity: item.quantity,
      note: item.note,
    });
    return {
      position,
      product_id: item.productId,
      // Kitchen tickets and receipts keep the name in the branch language at order time.
      name: localize(product.name, defaultLocale, defaultLocale),
      unit_minor: line.unitPriceCents,
      tax_rate_bp: product.tax_rate_bp,
      quantity: line.quantity,
      note: line.note,
      total: line.totalCents,
    };
  });
  const total = sumCents(lines.map((i) => i.total));
  if (total > MAX_ROUND_TOTAL_MINOR) throw unprocessable('TOTAL_LIMIT');
  if (limit !== null && (await visitSpend(db, g.visit_id)) + total > limit)
    throw unprocessable('SPEND_LIMIT');

  const id = randomUUID();
  const state = snapshot.requiresPrepayment
    ? 'AWAITING_PAYMENT'
    : snapshot.method === 'ROOM_CHARGE'
      ? 'AWAITING_ROOM_APPROVAL'
      : 'AWAITING_STAFF';
  await db.query(
    `INSERT INTO rounds (tenant_id, id, visit_id, guest_id, menu_id, request_key, fingerprint, policy, state, total_minor, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      p.tenantId,
      id,
      g.visit_id,
      g.id,
      menuId,
      key,
      hash,
      { ...snapshot, settings: resolved },
      state,
      total,
      input.note,
    ],
  );
  await db.query(
    `INSERT INTO lines (tenant_id, round_id, position, product_id, name, unit_minor, tax_rate_bp, quantity, note)
     SELECT $1, $2, x.position, x.product_id, x.name, x.unit_minor, x.tax_rate_bp, x.quantity, x.note
     FROM jsonb_to_recordset($3::jsonb)
       AS x(position int, product_id text, name text, unit_minor int, tax_rate_bp int, quantity int, note text)`,
    [p.tenantId, id, JSON.stringify(lines)],
  );
  await db.query(
    `INSERT INTO outbox (tenant_id, id, event_type, round_id, payload)
     VALUES ($1, $2, 'ROUND_SUBMITTED', $3, $4)`,
    [
      p.tenantId,
      randomUUID(),
      id,
      { roundId: id, visitId: g.visit_id, pointId: p.id, totalMinor: total, state },
    ],
  );
  return receipt(db, g, id);
}
