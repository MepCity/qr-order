import { randomUUID, randomBytes } from 'node:crypto';
import { initialRoundState, localize, priceLine, snapshotPayment, sumCents } from '@qr/domain';
import type { PoolClient } from 'pg';
import { issueCode, reviewBasket } from './basket-review.js';
import { ApiError, conflict, notFound, unauthorized, unprocessable } from './errors.js';
import { fingerprint } from './fingerprint.js';
import { sha256Hex } from './hash.js';
import { pricedItems } from './menu.repository.js';
import type { Point } from './point.repository.js';
import type { Basket } from './requests.js';
import { orderingStatus, pointSettings } from './settings.js';
import { joinVisit, touchVisit, visitSpend } from './visits.repository.js';

/** rounds.total_minor is bigint, but line arithmetic and receipts use 32-bit integers. */
const MAX_ROUND_TOTAL_MINOR = 2147483647;

interface Guest {
  id: string;
  visit_id: string;
}

/** An authentic, unexpired session at this point, whether or not its visit is still usable. */
interface Session extends Guest {
  usable: boolean;
}

/**
 * Opens a guest session. Ordering must be open first: a closed point does not open (or keep
 * alive) a visit. Then the guest joins the point's visit, which an AUTO point opens itself.
 */
export async function openGuest(db: PoolClient, p: Point) {
  const settings = pointSettings(p.settings, p.capabilities);
  const status = orderingStatus({
    settings,
    timeZone: p.branch.timeZone,
    hasMenu: p.menuId !== null,
    visitAvailable: true,
    at: new Date(),
  });
  if (!status.open) throw conflict('ORDERING_CLOSED', { reason: status.reason });
  const visitId = await joinVisit(db, p, settings.resolved.visit);
  if (!visitId) throw conflict('POINT_CLOSED');
  const token = randomBytes(32).toString('hex');
  const result = await db.query<{ expires_at: Date }>(
    `INSERT INTO guests (tenant_id, id, visit_id, token_hash)
     VALUES ($1, $2, $3, $4) RETURNING expires_at`,
    [p.tenantId, randomUUID(), visitId, sha256Hex(token)],
  );
  return { token, expiresAt: result.rows[0]?.expires_at };
}

/**
 * The session behind a bearer token: unexpired and of a visit at this point. `usable` says
 * whether its visit can still be used: a visit that closed, or an AUTO visit past its idle
 * deadline, ends every session in it for everything but replaying an accepted order (place).
 */
export async function sessionAt(db: PoolClient, p: Point, auth?: string): Promise<Session> {
  if (!auth?.match(/^Bearer [a-f0-9]{64}$/)) throw unauthorized('SESSION_REQUIRED');
  const { rows } = await db.query<Session>(
    `SELECT g.id, g.visit_id,
            (v.closed_at IS NULL AND (v.idle_minutes IS NULL
              OR idle_deadline(v.last_activity_at, v.idle_minutes) > now())) AS usable
     FROM guests g
     JOIN visits v ON (g.tenant_id, g.visit_id) = (v.tenant_id, v.id)
     WHERE g.token_hash = $1 AND g.expires_at > now() AND v.point_id = $2`,
    [sha256Hex(auth.slice(7)), p.id],
  );
  if (!rows[0]) throw unauthorized('SESSION_INVALID');
  return rows[0];
}

/**
 * The guest behind a bearer token, if the session is unexpired and its visit is still usable at
 * this point. A new AUTO visit starts with no rounds, so earlier guests' orders are never shown.
 */
export async function guestAt(db: PoolClient, p: Point, auth?: string): Promise<Guest> {
  const session = await sessionAt(db, p, auth);
  if (!session.usable) throw unauthorized('SESSION_INVALID');
  return session;
}

/**
 * What a guest sees of a round. The settings snapshot, point, menu and fingerprint stay on the
 * server: they are for staff, audits and replays, not for the guest.
 */
interface ReceiptHead {
  id: string;
  state: string;
  method: string;
  currency: string;
  totalMinor: number;
  note: string;
  createdAt: Date;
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
    `SELECT id, state, payment_method AS method, currency, total_minor::int AS "totalMinor",
            note, created_at AS "createdAt"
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

/** The database refused the menu because the point's binding changed after loadPoint read it. */
const isStaleMenu = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: unknown }).code === '23514' &&
  (error as { constraint?: unknown }).constraint === 'rounds_bound_menu';

/**
 * Places a round, or replays the one already accepted under this Idempotency-Key. A replay needs
 * an authentic, unexpired session, but not a usable visit: a guest whose visit closed after the
 * round was accepted can still learn that it was (the receipt), never place a new one.
 */
export async function place(db: PoolClient, p: Point, g: Session, key: string, input: Basket) {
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
  if (!g.usable) throw unauthorized('SESSION_INVALID');

  // Consistency without locking the hierarchy: `p` (point, chain, capabilities, settings, bound
  // menu) was read in one statement, so `settings` and `menuId` are one snapshot and the version
  // is compared with what the guest saw. The round stores exactly this snapshot. A concurrent
  // change either committed before that statement (the version differs: POLICY_CHANGED) or after
  // it (this round is consistently the old snapshot; a rebound menu is refused on insert). The
  // visit row lock below serialises rounds per visit.
  const settings = pointSettings(p.settings, p.capabilities);
  const { resolved } = settings;
  if (!(await touchVisit(db, g.visit_id))) throw unauthorized('SESSION_INVALID');
  const { menuId } = p;
  const status = orderingStatus({
    settings,
    timeZone: p.branch.timeZone,
    hasMenu: menuId !== null,
    visitAvailable: true,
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

  const products = await pricedItems(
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
  const limit = resolved.ordering.spendLimitMinor;
  if (limit !== null && (await visitSpend(db, g.visit_id)) + total > limit)
    throw unprocessable('SPEND_LIMIT');

  const id = randomUUID();
  // Branch, area, point label and currency are filled in by the database from the point, and the
  // ROUND_SUBMITTED event is written by it too (round_admission, round_submitted_event).
  try {
    await db.query(
      `INSERT INTO rounds (tenant_id, id, visit_id, guest_id, point_id, menu_id, request_key,
         fingerprint, payment_method, settings_version, settings, state, total_minor, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        p.tenantId,
        id,
        g.visit_id,
        g.id,
        p.id,
        menuId,
        key,
        hash,
        snapshot.method,
        settings.version,
        resolved,
        initialRoundState(snapshot.method),
        total,
        input.note,
      ],
    );
  } catch (error) {
    // The guest priced the basket against a menu that is no longer bound: like a settings
    // change, the client reloads the menu and confirms again.
    if (isStaleMenu(error)) throw conflict('POLICY_CHANGED');
    throw error;
  }
  await db.query(
    `INSERT INTO lines (tenant_id, round_id, position, product_id, name, unit_minor, tax_rate_bp, quantity, note)
     SELECT $1, $2, x.position, x.product_id, x.name, x.unit_minor, x.tax_rate_bp, x.quantity, x.note
     FROM jsonb_to_recordset($3::jsonb)
       AS x(position int, product_id text, name text, unit_minor int, tax_rate_bp int, quantity int, note text)`,
    [p.tenantId, id, JSON.stringify(lines)],
  );
  return receipt(db, g, id);
}
