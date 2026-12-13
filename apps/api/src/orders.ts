import { randomUUID, randomBytes } from 'node:crypto';
import {
  priceLine,
  resolvePaymentPolicy,
  snapshotPayment,
  sumCents,
  type PaymentPolicyInput,
} from '@qr/domain';
import type { PoolClient } from 'pg';
import { issueCode, reviewBasket } from './basket-review.js';
import type { Point } from './database.js';
import { ApiError, conflict, notFound, unauthorized } from './errors.js';
import { fingerprint } from './fingerprint.js';
import { sha256Hex } from './hash.js';
import type { Basket } from './requests.js';

/** rounds.total_minor is bigint, but line arithmetic and receipts use 32-bit integers. */
const MAX_ROUND_TOTAL_MINOR = 2147483647;

interface Guest {
  id: string;
  visit_id: string;
}
interface Product {
  id: string;
  name: string;
  price_minor: number;
  available: boolean;
}

export async function openGuest(db: PoolClient, p: Point) {
  // No row lock: if the visit closes concurrently the new token is simply never valid.
  const visit = (
    await db.query<{ id: string }>(
      'SELECT id FROM visits WHERE point_id=$1 AND closed_at IS NULL',
      [p.id],
    )
  ).rows[0];
  if (!visit) throw conflict('POINT_CLOSED');
  const token = randomBytes(32).toString('hex');
  const result = await db.query<{ expires_at: Date }>(
    `INSERT INTO guests(tenant_id,id,visit_id,token_hash,expires_at)
 VALUES ($1,$2,$3,$4,now()+interval '4 hours') RETURNING expires_at`,
    [p.tenant_id, randomUUID(), visit.id, sha256Hex(token)],
  );
  return { token, expiresAt: result.rows[0]?.expires_at };
}

export async function guestAt(db: PoolClient, p: Point, auth?: string): Promise<Guest> {
  if (!auth?.match(/^Bearer [a-f0-9]{64}$/)) throw unauthorized('SESSION_REQUIRED');
  const { rows } = await db.query<Guest>(
    `SELECT g.id,g.visit_id FROM guests g JOIN visits v ON
 (g.tenant_id,g.visit_id)=(v.tenant_id,v.id)
 WHERE g.token_hash=$1 AND g.expires_at>now() AND v.point_id=$2 AND v.closed_at IS NULL`,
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
 FROM rounds WHERE guest_id=$1 AND id=$2`,
    [g.id, id],
  );
  const [round] = head.rows;
  if (!round) throw notFound('ORDER_NOT_FOUND');
  const lines = await db.query<ReceiptLine>(
    `SELECT product_id AS "productId",name,quantity,unit_minor AS "unitMinor",note
 FROM lines WHERE round_id=$1 ORDER BY position`,
    [id],
  );
  return { ...round, items: lines.rows };
}

/** Advisory lock key serialising one guest's attempts with one Idempotency-Key. */
export const roundLockKey = (guestId: string, key: string) => guestId + key;

/**
 * Row locks below hold the policy, visit and prices the round is priced against until commit,
 * so a concurrent edit either waits for this order or is seen by it, never half of each.
 * FOR SHARE needs the column-level UPDATE grant in sql/001_init.sql.
 */
async function lockPolicy(db: PoolClient, p: Point): Promise<PaymentPolicyInput> {
  const { rows } = await db.query<PaymentPolicyInput>(
    'SELECT channel,allowed,capabilities,version FROM points WHERE tenant_id=$1 AND id=$2 FOR SHARE',
    [p.tenant_id, p.id],
  );
  if (!rows[0]) throw notFound('UNKNOWN_POINT');
  return rows[0];
}

async function lockOpenVisit(db: PoolClient, p: Point, g: Guest): Promise<void> {
  const { rowCount } = await db.query(
    'SELECT 1 FROM visits WHERE tenant_id=$1 AND id=$2 AND closed_at IS NULL FOR SHARE',
    [p.tenant_id, g.visit_id],
  );
  if (!rowCount) throw unauthorized('SESSION_INVALID');
}

export async function place(db: PoolClient, p: Point, g: Guest, key: string, input: Basket) {
  // Never queue on a key: a concurrent attempt answers at once and the client retries later.
  // A retry must replay the original snapshot even if pricing or policy has since changed.
  const lock = await db.query<{ acquired: boolean }>(
    'SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',
    [roundLockKey(g.id, key)],
  );
  if (!lock.rows[0]?.acquired) throw new ApiError(409, 'IN_PROGRESS', undefined, 1);
  const hash = fingerprint(input);
  const prior = (
    await db.query<{ id: string; fingerprint: string }>(
      'SELECT id,fingerprint FROM rounds WHERE guest_id=$1 AND request_key=$2',
      [g.id, key],
    )
  ).rows[0];
  if (prior) {
    if (hash !== prior.fingerprint) throw conflict('REQUEST_KEY_REUSED');
    return receipt(db, g, prior.id);
  }

  const policy = resolvePaymentPolicy(await lockPolicy(db, p));
  await lockOpenVisit(db, p, g);
  if (policy.version !== input.policyVersion) throw conflict('POLICY_CHANGED');
  if (!policy.methods.includes(input.payment)) throw conflict('METHOD_UNAVAILABLE');
  const snapshot = snapshotPayment(policy, input.payment, new Date());
  const products = await db.query<Product>(
    'SELECT id,name,price_minor,available FROM products WHERE id=ANY($1::text[]) FOR SHARE',
    [[...new Set(input.items.map((i) => i.productId))]],
  );
  const byId = new Map(products.rows.map((i) => [i.id, i]));
  const issues = reviewBasket(input.items, byId);
  if (issues.length) throw conflict(issueCode(issues), { items: issues });

  const lines = input.items.map((item, position) => {
    const product = byId.get(item.productId);
    if (!product) throw new Error('Reviewed basket lost a product');
    const line = priceLine({
      unitPriceCents: product.price_minor,
      quantity: item.quantity,
      note: item.note,
    });
    return {
      position,
      product_id: product.id,
      name: product.name,
      unit_minor: line.unitPriceCents,
      quantity: line.quantity,
      note: line.note,
      total: line.totalCents,
    };
  });
  const total = sumCents(lines.map((i) => i.total));
  if (total > MAX_ROUND_TOTAL_MINOR) throw new ApiError(422, 'TOTAL_LIMIT');
  const id = randomUUID();
  const state = snapshot.requiresPrepayment
    ? 'AWAITING_PAYMENT'
    : snapshot.method === 'ROOM_CHARGE'
      ? 'AWAITING_ROOM_APPROVAL'
      : 'AWAITING_STAFF';
  await db.query(
    `INSERT INTO rounds (tenant_id,id,visit_id,guest_id,request_key,fingerprint,policy,state,total_minor,note)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [p.tenant_id, id, g.visit_id, g.id, key, hash, snapshot, state, total, input.note],
  );
  await db.query(
    `INSERT INTO lines(tenant_id,round_id,position,product_id,name,unit_minor,quantity,note)
 SELECT $1,$2,x.position,x.product_id,x.name,x.unit_minor,x.quantity,x.note
 FROM jsonb_to_recordset($3::jsonb) AS x(position int, product_id text,name text,unit_minor int,quantity int,note text)`,
    [p.tenant_id, id, JSON.stringify(lines)],
  );
  await db.query(
    "INSERT INTO outbox(tenant_id,round_id,event_type) VALUES($1,$2,'ROUND_SUBMITTED')",
    [p.tenant_id, id],
  );
  return receipt(db, g, id);
}
