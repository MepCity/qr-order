import { randomUUID, randomBytes } from 'node:crypto';
import { initialRoundState, localize, priceLine, snapshotPayment, sumCents } from '@qr/domain';
import type { PoolClient } from 'pg';
import { reviewBasket, type CatalogEntry } from './basket-review.js';
import { ApiError, conflict, notFound, unauthorized, unprocessable } from './errors.js';
import { fingerprint, sameRequest } from './fingerprint.js';
import { sha256Hex } from './hash.js';
import { loadCatalog } from './menu.repository.js';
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
interface ReceiptSelection {
  /** Ids of the group and choice, so a client can show today's name in the guest's language. */
  groupId: string;
  choiceId: string;
  groupName: string;
  choiceName: string;
  priceDeltaMinor: number;
}
interface ReceiptLine {
  productId: string;
  name: string;
  quantity: number;
  /** Including the selected options. */
  unitMinor: number;
  note: string;
  selections: ReceiptSelection[];
}

/** A guest reads only its own rounds by id (GET /orders/{id}). */
export const receipt = (db: PoolClient, g: Guest, id: string) =>
  readReceipt(db, 'guest_id', g.id, id);

async function readReceipt(
  db: PoolClient,
  scope: 'guest_id' | 'visit_id',
  owner: string,
  id: string,
): Promise<ReceiptHead & { items: ReceiptLine[] }> {
  const head = await db.query<ReceiptHead>(
    `SELECT id, state, payment_method AS method, currency, total_minor::int AS "totalMinor",
            note, created_at AS "createdAt"
     FROM rounds WHERE ${scope} = $1 AND id = $2`,
    [owner, id],
  );
  const [round] = head.rows;
  if (!round) throw notFound('ORDER_NOT_FOUND');
  // Names and deltas come from the copies taken at order time, never from the live options.
  const lines = await db.query<ReceiptLine>(
    `SELECT l.product_id AS "productId", l.name, l.quantity, l.unit_minor AS "unitMinor", l.note,
            coalesce(
              (SELECT jsonb_agg(jsonb_build_object('groupId', s.group_id,
                        'choiceId', s.choice_id, 'groupName', s.group_name,
                        'choiceName', s.choice_name, 'priceDeltaMinor', s.price_delta_minor)
                      ORDER BY s.position)
               FROM line_selections s
               WHERE (s.tenant_id, s.round_id, s.line_position) = (l.tenant_id, l.round_id, l.position)),
              '[]'::jsonb) AS selections
     FROM lines l WHERE l.round_id = $1 ORDER BY l.position`,
    [id],
  );
  return { ...round, items: lines.rows };
}

/**
 * Advisory lock key serialising the attempts with one Idempotency-Key in one visit, whichever of
 * its sessions sends them. `key` is already lower case (requestKey in requests.ts).
 */
export const roundLockKey = (visitId: string, key: string) => visitId + key;

const hasNotes = (input: Basket) => input.note !== '' || input.items.some((i) => i.note !== '');

/** The database refused the menu because the point's binding changed after loadPoint read it. */
const isStaleMenu = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: unknown }).code === '23514' &&
  (error as { constraint?: unknown }).constraint === 'rounds_bound_menu';

/** The database refused the currency the guest confirmed: the branch now uses another. */
const isOtherCurrency = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: unknown }).code === '23514' &&
  (error as { constraint?: unknown }).constraint === 'rounds_confirmed_currency';

/**
 * Places a round, or replays the one already accepted under this Idempotency-Key. A replay needs
 * an authentic, unexpired session, but not a usable visit: a guest whose visit closed after the
 * round was accepted can still learn that it was (the receipt), never place a new one.
 *
 * The key is scoped to the visit, not to the session: copies of one draft in several tabs of a
 * browser open separate sessions of the same visit and send the draft's one key, so the second
 * gets the first one's receipt instead of a second round (docs/kararlar.md 13). Only the key's
 * holder can do that, and only with identical content; the key is 122 random bits that never
 * leave the browser storage of that draft.
 */
export async function place(db: PoolClient, p: Point, g: Session, key: string, input: Basket) {
  // Never queue on a key: a concurrent attempt answers at once and the client retries later.
  // A retry must replay the original snapshot even if pricing or settings have since changed.
  const lock = await db.query<{ acquired: boolean }>(
    'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired',
    [roundLockKey(g.visit_id, key)],
  );
  if (!lock.rows[0]?.acquired) throw new ApiError(409, 'IN_PROGRESS', undefined, 1);
  const prior = (
    await db.query<{ id: string; fingerprint: string }>(
      'SELECT id, fingerprint FROM rounds WHERE visit_id = $1 AND request_key = $2',
      [g.visit_id, key],
    )
  ).rows[0];
  if (prior) {
    // Compared under the version the round was written with (fingerprint.ts).
    if (!sameRequest(prior.fingerprint, input)) throw conflict('REQUEST_KEY_REUSED');
    return readReceipt(db, 'visit_id', g.visit_id, prior.id);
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
  // Same amounts in another currency are another order: the guest confirms again. The insert
  // below repeats this check against the branch row itself (rounds_confirmed_currency).
  if (input.currency !== p.branch.currency) throw conflict('CURRENCY_CHANGED');
  if (settings.version !== input.policyVersion) throw conflict('POLICY_CHANGED');
  if (!resolved.payment.methods.includes(input.payment)) throw conflict('METHOD_UNAVAILABLE');
  if (!resolved.ordering.notes && hasNotes(input)) throw unprocessable('NOTES_DISABLED');
  const snapshot = snapshotPayment(
    { methods: resolved.payment.methods, version: settings.version },
    input.payment,
    new Date(),
  );

  // Prices, availability and option groups are read in one statement, so from one snapshot
  // (loadCatalog); the guest confirmed that snapshot's unit prices (expectedUnitMinor).
  const read = await loadCatalog(
    db,
    menuId,
    p.branchId,
    input.items.map((i) => i.productId),
  );
  const products = new Map(read.items.map((item) => [item.productId, item]));
  const catalog = new Map<string, CatalogEntry>(
    read.items.map((item) => [
      item.productId,
      {
        price_minor: item.priceMinor,
        available: item.available,
        groups: read.options.get(item.productId) ?? [],
      },
    ]),
  );
  const review = reviewBasket(input.items, catalog);
  if (!review.ok) {
    if (review.code === 'INVALID_SELECTION')
      throw unprocessable('INVALID_SELECTION', { items: review.issues });
    throw conflict(review.code, { items: review.issues });
  }

  // Kitchen tickets and receipts keep names in the branch language at order time.
  const { defaultLocale } = p.branch;
  const name = (text: Readonly<Record<string, string>>) =>
    localize(text, defaultLocale, defaultLocale);
  const selections: Record<string, unknown>[] = [];
  const lines = input.items.map((item, position) => {
    const product = products.get(item.productId);
    const reviewed = review.lines[position];
    if (!product || !reviewed) throw new Error('Reviewed basket lost a line');
    const line = priceLine({
      unitPriceCents: product.priceMinor,
      quantity: item.quantity,
      extraCents: reviewed.selected.map((s) => s.choice.priceDeltaMinor),
      note: item.note,
    });
    if (line.unitPriceCents !== reviewed.unitMinor) throw new Error('Line price mismatch');
    reviewed.selected.forEach(({ group, choice }, index) =>
      selections.push({
        line_position: position,
        position: index,
        group_id: group.id,
        choice_id: choice.id,
        group_name: name(group.name),
        choice_name: name(choice.name),
        price_delta_minor: choice.priceDeltaMinor,
        product_id: choice.productId,
        station: choice.station,
      }),
    );
    return {
      position,
      product_id: item.productId,
      name: name(product.name),
      base_minor: product.priceMinor,
      unit_minor: line.unitPriceCents,
      // The whole line, set menus included, is taxed at the product's rate (stage H apportions).
      tax_rate_bp: product.taxRateBp,
      station: product.station,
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
  // Branch, area and point label are filled in by the database from the point, which also
  // checks the confirmed currency against the branch and writes the ROUND_SUBMITTED event
  // (round_admission, round_submitted_event).
  try {
    await db.query(
      `INSERT INTO rounds (tenant_id, id, visit_id, guest_id, point_id, menu_id, currency,
         request_key, fingerprint, payment_method, settings_version, settings, state, total_minor,
         note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        p.tenantId,
        id,
        g.visit_id,
        g.id,
        p.id,
        menuId,
        input.currency,
        key,
        fingerprint(input),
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
    if (isOtherCurrency(error)) throw conflict('CURRENCY_CHANGED');
    throw error;
  }
  try {
    await insertLines(db, p.tenantId, id, lines, selections);
  } catch (error) {
    const line = stockedOutLine(error);
    if (line === null) throw error;
    // Stopped at the branch after the catalog was read: the answer the read would have given.
    throw conflict('ITEM_UNAVAILABLE', {
      items: [
        {
          index: line,
          productId: input.items[line]?.productId ?? '',
          reason: 'ITEM_UNAVAILABLE',
        },
      ],
    });
  }
  // A round that needs no staff approval is accepted when its transaction ends (release_round,
  // 0009_operations.sql); checked now, so this answer and every replay show the same state.
  await db.query('SET CONSTRAINTS release_round IMMEDIATE');
  return receipt(db, g, id);
}

/** The line a stock stop refused (lines_stock_check, 0009_operations.sql), or null. */
function stockedOutLine(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const { code, constraint, detail } = error as {
    code?: unknown;
    constraint?: unknown;
    detail?: unknown;
  };
  if (
    code !== '23514' ||
    (constraint !== 'lines_stocked_out' && constraint !== 'line_selections_stocked_out')
  )
    return null;
  const line = Number(detail);
  return Number.isInteger(line) && line >= 0 ? line : null;
}

async function insertLines(
  db: PoolClient,
  tenantId: string,
  id: string,
  lines: readonly Record<string, unknown>[],
  selections: readonly Record<string, unknown>[],
): Promise<void> {
  await db.query(
    `INSERT INTO lines (tenant_id, round_id, position, product_id, name, base_minor, unit_minor,
       tax_rate_bp, station, quantity, note)
     SELECT $1, $2, x.position, x.product_id, x.name, x.base_minor, x.unit_minor, x.tax_rate_bp,
       x.station, x.quantity, x.note
     FROM jsonb_to_recordset($3::jsonb)
       AS x(position int, product_id text, name text, base_minor int, unit_minor int,
         tax_rate_bp int, station text, quantity int, note text)`,
    [tenantId, id, JSON.stringify(lines)],
  );
  if (selections.length)
    await db.query(
      `INSERT INTO line_selections (tenant_id, round_id, line_position, position, group_id,
         choice_id, group_name, choice_name, price_delta_minor, product_id, station)
       SELECT $1, $2, s.line_position, s.position, s.group_id, s.choice_id, s.group_name,
         s.choice_name, s.price_delta_minor, s.product_id, s.station
       FROM jsonb_to_recordset($3::jsonb)
         AS s(line_position int, position int, group_id text, choice_id text, group_name text,
           choice_name text, price_delta_minor int, product_id text, station text)`,
      [tenantId, id, JSON.stringify(selections)],
    );
}
