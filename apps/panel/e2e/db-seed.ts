import { execFileSync } from 'node:child_process';

/**
 * Test data the browser cannot make in reasonable time (more than a page of payments or
 * findings), written straight into the lab's disposable database as its superuser, through
 * `psql` inside the lab's PostgreSQL container. lab.mjs passes both values for e2e runs only.
 */
function seedTarget(): { readonly container: string; readonly url: URL } {
  const container = process.env.QR_E2E_POSTGRES_CONTAINER;
  const superuser = process.env.QR_E2E_SUPERUSER;
  if (!container || !superuser) {
    throw new Error(
      'QR_E2E_POSTGRES_CONTAINER and QR_E2E_SUPERUSER must be set by lab.mjs (pnpm verify:e2e)',
    );
  }
  return { container, url: new URL(superuser) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A UUID checked before it is written into SQL text (ids come from API answers). */
export function sqlUuid(value: string): string {
  if (!UUID.test(value)) throw new Error(`not a uuid: ${value}`);
  return `'${value}'::uuid`;
}

/** Runs `sql` in one transaction and returns psql's unaligned, tuples-only output lines. */
export function runSeedSql(sql: string): string[] {
  const { container, url } = seedTarget();
  const out = execFileSync(
    'docker',
    [
      'exec',
      '-i',
      '-e',
      'PGPASSWORD',
      container,
      'psql',
      '-h',
      '127.0.0.1',
      '-U',
      decodeURIComponent(url.username),
      '-d',
      decodeURIComponent(url.pathname.slice(1)),
      '-v',
      'ON_ERROR_STOP=1',
      '-q',
      '-A',
      '-t',
      '--single-transaction',
    ],
    {
      input: sql,
      encoding: 'utf8',
      env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) },
      timeout: 30_000,
    },
  );
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Today's business day of a branch, as the database computes it (05:00 rule, branch zone). */
const branchDay = (branch: string) =>
  `(SELECT ledger.business_day(now(), b.time_zone) FROM public.branches AS b WHERE b.id = ${branch})`;

const paymentColumns =
  'tenant_id, branch_id, visit_id, account_id, scope, amount_minor, currency, state, ' +
  'request_key, fingerprint, order_code, return_code, business_day, created_at, expires_at, ' +
  'opened_at, redirect, ended_at';

/** The branch's tenant and that tenant's active payment account, as a FROM clause. */
const branchAccount = (branch: string) => `public.branches AS b
  JOIN ledger.payment_accounts AS a ON a.tenant_id = b.tenant_id AND a.disabled_at IS NULL
  WHERE b.id = ${branch}`;

/**
 * Inserts `count` ended (CANCELLED) payments of 10,00 on `visitId`, created now, so every
 * payment made before is beyond the first page of the branch's list.
 */
export function seedEndedPayments(branchId: string, visitId: string, count: number): void {
  const branch = sqlUuid(branchId);
  runSeedSql(`INSERT INTO ledger.payments (${paymentColumns})
SELECT b.tenant_id, b.id, ${sqlUuid(visitId)}, a.id, 'TABLE', 1000, b.currency, 'CANCELLED',
  gen_random_uuid(), md5(random()::text), substr(md5(random()::text), 1, 20),
  substr(md5(random()::text) || md5(random()::text), 1, 43), ${branchDay(branch)},
  now(), now() + interval '15 minutes', NULL, NULL, now()
FROM generate_series(1, ${Math.trunc(count)}) AS g, ${branchAccount(branch)};`);
}

/**
 * Inserts one payment under way (PENDING, expiring in 15 minutes) of `amountMinor` on `visitId`,
 * created a minute ago, and returns its id.
 */
export function seedPendingPayment(branchId: string, visitId: string, amountMinor: number): string {
  const branch = sqlUuid(branchId);
  const [id] = runSeedSql(`INSERT INTO ledger.payments (${paymentColumns})
SELECT b.tenant_id, b.id, ${sqlUuid(visitId)}, a.id, 'TABLE', ${Math.trunc(amountMinor)},
  b.currency, 'PENDING', gen_random_uuid(), md5(random()::text),
  substr(md5(random()::text), 1, 20), substr(md5(random()::text) || md5(random()::text), 1, 43),
  ${branchDay(branch)}, now() - interval '1 minute', now() + interval '15 minutes',
  now() - interval '1 minute', '{"url": "http://127.0.0.1:9/e2e"}'::jsonb, NULL
FROM ${branchAccount(branch)}
RETURNING id;`);
  if (!id) throw new Error('pending payment not inserted');
  return id;
}

/**
 * Records a STATE_MISMATCH finding for `paymentId` an hour ago (today's business day), then
 * `newer` findings of the same account without a payment, created now: the payment's finding is
 * beyond the first page of the tenant's findings. Returns the payment's finding id.
 */
export function seedBuriedFinding(branchId: string, paymentId: string, newer: number): string {
  const branch = sqlUuid(branchId);
  const payment = sqlUuid(paymentId);
  const [id] = runSeedSql(`INSERT INTO ledger.reconciliation_findings
  (tenant_id, account_id, kind, payment_id, business_day, details, dedupe_key, created_at)
SELECT p.tenant_id, p.account_id, 'STATE_MISMATCH', p.id, ${branchDay(branch)},
  '{"ourState": "CANCELLED", "theirState": "CAPTURED"}'::jsonb,
  'e2e-buried:' || p.id, now() - interval '1 hour'
FROM ledger.payments AS p WHERE p.id = ${payment}
RETURNING id;
INSERT INTO ledger.reconciliation_findings
  (tenant_id, account_id, kind, provider_ref, details, dedupe_key, created_at)
SELECT p.tenant_id, p.account_id, 'MISSING_LOCAL', 'e2e-' || substr(md5(random()::text), 1, 16),
  '{}'::jsonb, 'e2e-newer:' || gen_random_uuid(), now()
FROM ledger.payments AS p, generate_series(1, ${Math.trunc(newer)}) AS g WHERE p.id = ${payment};`);
  if (!id) throw new Error('finding not inserted');
  return id;
}
