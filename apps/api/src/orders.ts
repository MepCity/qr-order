import { randomUUID, createHash, randomBytes } from 'node:crypto';
import { ConflictException, UnauthorizedException, NotFoundException } from '@nestjs/common';
import { priceLine, resolvePaymentPolicy, snapshotPayment, sumCents } from '@qr/domain';
import type { PoolClient } from 'pg';
import type { Point } from './database.js';
import type { Basket } from './requests.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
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
  const visit = (
    await db.query<{ id: string }>(
      'SELECT id FROM visits WHERE point_id=$1 AND closed_at IS NULL FOR SHARE',
      [p.id],
    )
  ).rows[0];
  if (!visit) throw new ConflictException('POINT_CLOSED');
  const token = randomBytes(32).toString('hex');
  const result = await db.query(
    `INSERT INTO guests(tenant_id,id,visit_id,token_hash,expires_at)
 VALUES ($1,$2,$3,$4,now()+interval '4 hours') RETURNING expires_at`,
    [p.tenant_id, randomUUID(), visit.id, sha(token)],
  );
  return { token, expiresAt: result.rows[0].expires_at };
}
export async function guestAt(db: PoolClient, p: Point, auth?: string) {
  if (!auth?.match(/^Bearer [a-f0-9]{64}$/)) throw new UnauthorizedException('SESSION_REQUIRED');
  const { rows } = await db.query<Guest>(
    `SELECT g.id,g.visit_id FROM guests g JOIN visits v ON
 (g.tenant_id,g.visit_id)=(v.tenant_id,v.id)
 WHERE g.token_hash=$1 AND g.expires_at>now() AND v.point_id=$2 AND v.closed_at IS NULL FOR SHARE OF v`,
    [sha(auth.slice(7)), p.id],
  );
  if (!rows[0]) throw new UnauthorizedException('SESSION_INVALID');
  return rows[0];
}

export async function receipt(db: PoolClient, g: Guest, id: string) {
  const head = await db.query(
    `SELECT id, state, note, policy, total_minor::int AS "totalMinor"
 FROM rounds WHERE guest_id=$1 AND id=$2`,
    [g.id, id],
  );
  if (!head.rows[0]) throw new NotFoundException('ORDER_NOT_FOUND');
  const lines = await db.query(
    `SELECT product_id AS "productId",name,quantity,unit_minor AS "unitMinor",note
 FROM lines WHERE round_id=$1 ORDER BY position`,
    [id],
  );
  return { ...head.rows[0], items: lines.rows };
}
export async function place(db: PoolClient, p: Point, g: Guest, key: string, input: Basket) {
  // Retries for one guest and one key wait for the first commit. A retry must
  // replay the original snapshot even if pricing or policy has since changed.
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [g.id + key]);
  const hash = sha(JSON.stringify(input));
  const prior = (
    await db.query('SELECT id,fingerprint FROM rounds WHERE guest_id=$1 AND request_key=$2', [
      g.id,
      key,
    ])
  ).rows[0];
  if (prior) {
    if (hash !== prior.fingerprint) throw new ConflictException('REQUEST_KEY_REUSED');
    return receipt(db, g, prior.id);
  }
  const policy = resolvePaymentPolicy(p);
  if (policy.version !== input.policyVersion) throw new ConflictException('POLICY_CHANGED');
  if (!policy.methods.includes(input.payment)) throw new ConflictException('METHOD_UNAVAILABLE');
  const snapshot = snapshotPayment(policy, input.payment, new Date());
  const products = await db.query<Product>(
    'SELECT id,name,price_minor,available FROM products WHERE id=ANY($1::text[]) FOR SHARE',
    [input.items.map((i) => i.productId)],
  );
  const byId = new Map(products.rows.map((i) => [i.id, i]));
  const lines = input.items.map((item, position) => {
    const product = byId.get(item.productId);
    if (!product?.available) throw new ConflictException('ITEM_UNAVAILABLE');
    if (product.price_minor !== item.expectedUnitMinor)
      throw new ConflictException('PRICE_CHANGED');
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
  if (total > 2147483647) throw new ConflictException('TOTAL_LIMIT');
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
