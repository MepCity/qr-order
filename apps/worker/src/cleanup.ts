export interface CleanupOptions {
  /** Rows per statement. Each batch is its own short transaction. */
  readonly batchSize: number;
  /** Upper bound of batches per phase and run, so one run always ends. */
  readonly maxBatches: number;
  /**
   * Sessions are deleted only this long after they expired. An order that validated the session
   * just before expiry can still be committing; no request runs anywhere near this long.
   */
  readonly sessionGraceMinutes: number;
}

export const CLEANUP_DEFAULTS: CleanupOptions = Object.freeze({
  batchSize: 500,
  maxBatches: 200,
  sessionGraceMinutes: 60,
});

export interface CleanupResult {
  readonly closedVisits: number;
  readonly deletedSessions: number;
  /** Idempotency records of admin creates older than 24 hours (0008_admin_requests.sql). */
  readonly expiredRequestKeys: number;
  /** Change feed rows older than 48 hours, as a prefix per branch (0009_operations.sql). */
  readonly purgedFeedRows: number;
  /**
   * Sealed notification bodies older than 30 days and credentials of accounts disabled more than
   * 400 days ago (ledger.purge_payment_data, 0012_payments_api.sql).
   */
  readonly purgedPaymentData: number;
}

/** A pg Pool or Client connected as qr_worker. */
export interface Queryable {
  query(sql: string, values: unknown[]): Promise<{ rowCount: number | null }>;
}

/**
 * Closes AUTO visits whose idle time has passed, at the moment they became idle (not at the
 * moment the job noticed). Rows locked by a running order are skipped and picked up next time;
 * the order itself extends the visit if it commits. A busy visit (a round waiting for staff or a
 * ticket not finished: visit_busy) stays open until its work is done; staff acting on it count as
 * activity, so it closes one idle period after the last of that.
 */
const closeIdleVisits = `
  WITH due AS (
    SELECT tenant_id, id FROM visits
    WHERE mode = 'AUTO' AND closed_at IS NULL
      AND idle_deadline(last_activity_at, idle_minutes) <= now()
      AND NOT visit_busy(tenant_id, id)
    ORDER BY last_activity_at
    LIMIT $1
    FOR UPDATE SKIP LOCKED
  )
  UPDATE visits AS v SET closed_at = idle_deadline(v.last_activity_at, v.idle_minutes)
  FROM due WHERE (v.tenant_id, v.id) = (due.tenant_id, due.id)`;

/**
 * Deletes expired sessions that never placed a round. Sessions with rounds stay: rounds reference
 * them as the guest share of the order history, and their token hash is useless once expired.
 * The worker cannot read rounds; guest_has_rounds answers for one session at a time.
 */
const deleteExpiredSessions = `
  WITH doomed AS (
    SELECT g.tenant_id, g.id FROM guests AS g
    WHERE g.expires_at < now() - make_interval(mins => $2)
      AND NOT guest_has_rounds(g.tenant_id, g.id)
    ORDER BY g.expires_at
    LIMIT $1
    FOR UPDATE SKIP LOCKED
  )
  DELETE FROM guests AS g USING doomed WHERE (g.tenant_id, g.id) = (doomed.tenant_id, doomed.id)`;

/**
 * Forgets admin Idempotency-Keys after 24 hours; the worker's policies admit no younger record,
 * so the age is the database's to judge, not this statement's.
 */
const deleteOldRequestKeys = `
  WITH old AS (
    SELECT tenant_id, key FROM admin_requests
    ORDER BY created_at
    LIMIT $1
    FOR UPDATE SKIP LOCKED
  )
  DELETE FROM admin_requests AS r USING old WHERE (r.tenant_id, r.key) = (old.tenant_id, old.key)`;

/**
 * Purges the change feed after 48 hours, per branch a prefix of its positions so a reader never
 * skips a hole (feed_purge, 0009_operations.sql; the job has no right on the feed itself). A
 * screen asking for a purged position gets `reset` and reloads (feed_read, 0010).
 */
const purgeOldFeed = 'SELECT * FROM feed_purge($1)';

/**
 * Removes old payment secrets (docs/tahsilat.md "Saklama"). The function returns how many it
 * removed; one row per removed item gives the statement the row count the batching reads.
 */
const purgePaymentData = 'SELECT 1 FROM generate_series(1, ledger.purge_payment_data($1))';

function checkOptions(options: CleanupOptions): void {
  const { batchSize, maxBatches, sessionGraceMinutes } = options;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10_000)
    throw new RangeError('batchSize must be 1–10000');
  if (!Number.isSafeInteger(maxBatches) || maxBatches < 1)
    throw new RangeError('maxBatches must be positive');
  if (!Number.isSafeInteger(sessionGraceMinutes) || sessionGraceMinutes < 1)
    throw new RangeError('sessionGraceMinutes must be at least 1');
}

async function inBatches(
  db: Queryable,
  sql: string,
  params: (batch: number) => unknown[],
  options: CleanupOptions,
): Promise<number> {
  let total = 0;
  for (let i = 0; i < options.maxBatches; i++) {
    const { rowCount } = await db.query(sql, params(options.batchSize));
    total += rowCount ?? 0;
    if ((rowCount ?? 0) < options.batchSize) break;
  }
  return total;
}

/**
 * One cleanup run across all tenants, as qr_worker (no tenant context, no BYPASSRLS; the role's
 * policies admit exactly these rows). Idempotent and safe to run concurrently: a second run skips
 * rows the first one holds and finds nothing left to do afterwards.
 */
export async function runCleanup(
  db: Queryable,
  overrides: Partial<CleanupOptions> = {},
): Promise<CleanupResult> {
  const options = { ...CLEANUP_DEFAULTS, ...overrides };
  checkOptions(options);
  const closedVisits = await inBatches(db, closeIdleVisits, (n) => [n], options);
  const deletedSessions = await inBatches(
    db,
    deleteExpiredSessions,
    (n) => [n, options.sessionGraceMinutes],
    options,
  );
  const expiredRequestKeys = await inBatches(db, deleteOldRequestKeys, (n) => [n], options);
  const purgedFeedRows = await inBatches(db, purgeOldFeed, (n) => [n], options);
  const purgedPaymentData = await inBatches(db, purgePaymentData, (n) => [n], options);
  return { closedVisits, deletedSessions, expiredRequestKeys, purgedFeedRows, purgedPaymentData };
}
