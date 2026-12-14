import { randomUUID } from 'node:crypto';
import { withTenant, writeTenant, type TenantDefinition } from '@qr/database';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXIT, cleanupCommand } from '../../src/cli-main.js';
import { runCleanup } from '../../src/cleanup.js';

/**
 * scripts/lab.mjs runs this suite against the provisioned, migrated and seeded lab database:
 * QR_TEST_OWNER is qr_owner (fixtures), QR_WORKER_DATABASE the cleanup role. The job works across
 * tenants, so every assertion looks at this file's own rows only.
 */
const ownerUrl = process.env.QR_TEST_OWNER ?? '';
const workerUrl = process.env.QR_WORKER_DATABASE ?? '';
if (
  process.env.QR_MODE !== 'local' ||
  !ownerUrl ||
  !workerUrl ||
  new URL(workerUrl).hostname !== '127.0.0.1' ||
  new URL(workerUrl).username !== 'qr_worker'
)
  throw Error('Use pnpm verify');

const owner = new pg.Client({ connectionString: ownerUrl });
const worker = new pg.Client({ connectionString: workerUrl });

const definition = (points: number): TenantDefinition => ({
  name: 'Cleanup',
  capabilities: ['PAY_LATER'],
  settings: { payment: { methods: ['PAY_LATER'] }, visit: { mode: 'AUTO', idleMinutes: 30 } },
  products: [{ id: 'tea', name: { tr: 'Çay' }, taxRateBp: 1000, station: 'BAR' }],
  menus: [
    {
      key: 'main',
      name: 'Ana',
      sections: [{ id: 's', name: { tr: 'S' }, items: [{ productId: 'tea', priceMinor: 5000 }] }],
    },
  ],
  brands: [
    {
      name: 'Cleanup',
      theme: 'default',
      branches: [
        {
          name: 'Merkez',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'tr',
          menu: 'main',
          areas: [
            {
              name: 'Salon',
              points: Array.from({ length: points }, (_, i) => ({
                alias: 'p' + i,
                label: { tr: 'Masa ' + i },
                kind: 'TABLE' as const,
              })),
            },
          ],
        },
      ],
    },
  ],
});

interface Tenant {
  id: string;
  menuId: string;
  points: { id: string; branchId: string; areaId: string | null; label: string }[];
}

async function tenant(points = 6): Promise<Tenant> {
  const written = await writeTenant(owner, definition(points));
  return {
    id: written.tenantId,
    menuId: written.menus.main ?? '',
    points: Object.values(written.points),
  };
}

const asOwner = <T>(t: Tenant, fn: () => Promise<T>) => withTenant(owner, t.id, fn);

/** A visit whose last activity was `idleFor` minutes ago. */
async function visit(
  t: Tenant,
  point: number,
  {
    mode = 'AUTO',
    idleFor = 0,
    closed = false,
  }: { mode?: string; idleFor?: number; closed?: boolean },
): Promise<string> {
  const id = randomUUID();
  const pointId = t.points[point]?.id;
  await asOwner(t, () =>
    owner.query(
      `INSERT INTO visits (tenant_id, id, point_id, mode, idle_minutes, opened_at, last_activity_at,
         closed_at)
       VALUES ($1, $2, $3, $4, $5, now() - make_interval(mins => $6 + 1),
         now() - make_interval(mins => $6),
         CASE WHEN $7::boolean THEN now() - make_interval(mins => $6) END)`,
      [t.id, id, pointId, mode, mode === 'AUTO' ? 30 : null, idleFor, closed],
    ),
  );
  return id;
}

/** A guest session that expired `expiredFor` minutes ago (negative: still valid). */
async function guest(t: Tenant, visitId: string, expiredFor: number): Promise<string> {
  const id = randomUUID();
  await asOwner(t, () =>
    owner.query(
      `INSERT INTO guests (tenant_id, id, visit_id, token_hash, created_at, expires_at)
       VALUES ($1, $2, $3, $4, now() - make_interval(mins => $5 + 240),
         now() - make_interval(mins => $5))`,
      [t.id, id, visitId, randomUUID().replaceAll('-', '').padEnd(64, '0'), expiredFor],
    ),
  );
  return id;
}

/**
 * A round with one line; the guest session must still be live (round_admission). Without staff
 * approval it is accepted at commit and its ticket opens (release_round, 0009_operations.sql).
 */
async function round(
  t: Tenant,
  point: number,
  visitId: string,
  guestId: string,
  staffApproval = false,
): Promise<string> {
  const id = randomUUID();
  await asOwner(t, async () => {
    await owner.query(
      `INSERT INTO rounds (tenant_id, id, visit_id, guest_id, point_id, menu_id, request_key,
         fingerprint, payment_method, settings_version, settings, state, total_minor, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'f', 'PAY_LATER', $8, $9, 'AWAITING_STAFF', 5000, '')`,
      [
        t.id,
        id,
        visitId,
        guestId,
        t.points[point]?.id,
        t.menuId,
        randomUUID(),
        '0'.repeat(32),
        { ordering: { staffApproval } },
      ],
    );
    await owner.query(
      `INSERT INTO lines (tenant_id, round_id, position, product_id, name, base_minor, unit_minor,
         tax_rate_bp, station, quantity, note)
       VALUES ($1, $2, 0, 'tea', 'Çay', 5000, 5000, 1000, 'BAR', 1, '')`,
      [t.id, id],
    );
  });
  return id;
}

/** Lets a session expire `expiredFor` minutes ago, after it was used. */
async function expire(t: Tenant, guestId: string, expiredFor: number): Promise<void> {
  await asOwner(t, () =>
    owner.query(
      `UPDATE guests SET created_at = now() - make_interval(mins => $2 + 240),
         expires_at = now() - make_interval(mins => $2)
       WHERE id = $1`,
      [guestId, expiredFor],
    ),
  );
}

async function visitState(t: Tenant, id: string) {
  const { rows } = await asOwner(t, () =>
    owner.query<{ closed_at: Date | null; deadline: Date | null; last: Date }>(
      `SELECT closed_at, idle_deadline(last_activity_at, idle_minutes) AS deadline,
              last_activity_at AS last
       FROM visits WHERE id = $1`,
      [id],
    ),
  );
  return rows[0];
}

async function guestExists(t: Tenant, id: string): Promise<boolean> {
  const { rowCount } = await asOwner(t, () =>
    owner.query('SELECT 1 FROM guests WHERE id = $1', [id]),
  );
  return rowCount === 1;
}

beforeAll(async () => {
  await owner.connect();
  await worker.connect();
});
afterAll(async () => {
  await worker.end();
  await owner.end();
});

describe('cleanup job', () => {
  it('closes idle AUTO visits at the moment they became idle, and nothing else', async () => {
    const t = await tenant();
    const idle = await visit(t, 0, { idleFor: 45 });
    const fresh = await visit(t, 1, { idleFor: 5 });
    const staff = await visit(t, 2, { mode: 'STAFF', idleFor: 600 });
    const stay = await visit(t, 3, { mode: 'STAY', idleFor: 600 });
    const closed = await visit(t, 4, { idleFor: 90, closed: true });
    const closedBefore = await visitState(t, closed);

    await runCleanup(worker);

    const after = await visitState(t, idle);
    expect(after?.closed_at).toEqual(after?.deadline);
    expect((await visitState(t, fresh))?.closed_at).toBeNull();
    expect((await visitState(t, staff))?.closed_at).toBeNull();
    expect((await visitState(t, stay))?.closed_at).toBeNull();
    expect(await visitState(t, closed)).toEqual(closedBefore);
  });

  it('deletes expired sessions without rounds after the grace period and keeps the rest', async () => {
    const t = await tenant();
    const v = await visit(t, 0, { mode: 'STAFF' });
    const stale = await guest(t, v, 120);
    const inGrace = await guest(t, v, 10);
    const valid = await guest(t, v, -60);
    const ordered = await guest(t, v, -60);
    await round(t, 0, v, ordered);
    await expire(t, ordered, 600);

    await runCleanup(worker, { sessionGraceMinutes: 60 });

    expect(await guestExists(t, stale)).toBe(false);
    expect(await guestExists(t, inGrace)).toBe(true);
    expect(await guestExists(t, valid)).toBe(true);
    expect(await guestExists(t, ordered)).toBe(true);
  });

  it('is idempotent: a second run changes nothing', async () => {
    const t = await tenant();
    const idle = await visit(t, 0, { idleFor: 60 });
    const v = await visit(t, 1, { mode: 'STAFF' });
    await guest(t, v, 300);
    await runCleanup(worker);
    const first = await visitState(t, idle);
    await runCleanup(worker);
    expect(await visitState(t, idle)).toEqual(first);
    const { rows } = await asOwner(t, () =>
      owner.query<{ n: number }>('SELECT count(*)::int AS n FROM guests WHERE visit_id = $1', [v]),
    );
    expect(rows[0]?.n).toBe(0);
  });

  it('leaves a busy AUTO visit open, however idle, and closes it once its work is done', async () => {
    const t = await tenant();
    // Its guest ordered while the visit was fresh, then nobody touched it for an hour.
    const waiting = await visit(t, 0, { idleFor: 0 });
    const cooking = await visit(t, 1, { idleFor: 0 });
    const awaitingRound = await round(t, 0, waiting, await guest(t, waiting, -60), true);
    await round(t, 1, cooking, await guest(t, cooking, -60));
    await asOwner(t, () =>
      owner.query(
        `UPDATE visits SET opened_at = now() - interval '2 hours',
           last_activity_at = now() - interval '1 hour' WHERE id = ANY ($1)`,
        [[waiting, cooking]],
      ),
    );
    const busy = await worker.query<{ busy: boolean }>(
      'SELECT visit_busy($1, v) AS busy FROM unnest($2::uuid[]) AS v',
      [t.id, [waiting, cooking]],
    );
    expect(busy.rows).toEqual([{ busy: true }, { busy: true }]);

    await runCleanup(worker);
    expect((await visitState(t, waiting))?.closed_at).toBeNull();
    expect((await visitState(t, cooking))?.closed_at).toBeNull();

    // The round is rejected and the ticket served (by hand here; staff functions in E2).
    await asOwner(t, async () => {
      await owner.query(
        `UPDATE rounds SET state = 'REJECTED', ended_at = now(), end_reason = 'test' WHERE id = $1`,
        [awaitingRound],
      );
      for (const state of ['IN_PROGRESS', 'READY', 'SERVED'])
        await owner.query(
          `UPDATE tickets SET state = $2,
             started_at = coalesce(started_at, now()),
             ready_at = CASE WHEN $2 IN ('READY', 'SERVED') THEN coalesce(ready_at, now()) END,
             served_at = CASE WHEN $2 = 'SERVED' THEN now() END
           WHERE visit_id = $1`,
          [cooking, state],
        );
    });
    await runCleanup(worker);
    for (const id of [waiting, cooking]) {
      const after = await visitState(t, id);
      expect(after?.closed_at).toEqual(after?.deadline);
    }
  });

  it('purges the change feed after 48 hours as a prefix per branch, never leaving a hole', async () => {
    const t = await tenant();
    const branch = t.points[0]?.branchId;
    const seqs = async () =>
      (
        await asOwner(t, () =>
          owner.query<{ seq: number }>(
            'SELECT seq::int AS seq FROM branch_feed WHERE branch_id = $1 ORDER BY seq',
            [branch],
          ),
        )
      ).rows.map((r) => r.seq);
    // A feed of known shape after the tenant's own (young) setup rows: old, old, young, old.
    // Commit order is not age, so the last old row sits behind a young one. A row is sealed once
    // numbered, so the rows are written numbered.
    const head = await asOwner(t, async () => {
      await owner.query('DELETE FROM branch_feed WHERE branch_id = $1', [branch]);
      const { rows } = await owner.query<{ seq: number }>(
        'SELECT seq::int AS seq FROM branch_feed_heads WHERE branch_id = $1',
        [branch],
      );
      const at = rows[0]!.seq;
      await owner.query(
        `INSERT INTO branch_feed (tenant_id, branch_id, seq, kind, entity_id, at)
         SELECT $1, $2, $3 + n, 'STOCK', 'x' || n,
                CASE WHEN n = 3 THEN now() ELSE now() - make_interval(hours => 48 + n) END
         FROM generate_series(1, 4) AS n`,
        [t.id, branch, at],
      );
      await owner.query('UPDATE branch_feed_heads SET seq = $2 WHERE branch_id = $1', [
        branch,
        at + 4,
      ]);
      return at;
    });
    // The job has no right on the feed itself, only feed_purge.
    expect(
      await worker.query('DELETE FROM branch_feed WHERE seq IS NOT NULL').catch((e) => e.code),
    ).toBe('42501');
    const result = await runCleanup(worker);
    expect(result.purgedFeedRows).toBeGreaterThanOrEqual(2);
    expect(await seqs()).toEqual([head + 3, head + 4]);
    expect((await runCleanup(worker)).purgedFeedRows).toBe(0);
  });

  it('forgets admin Idempotency-Keys after 24 hours and cannot touch younger ones', async () => {
    const t = await tenant();
    const record = async (hoursAgo: number) => {
      const key = randomUUID();
      await asOwner(t, () =>
        owner.query(
          `INSERT INTO admin_requests (tenant_id, key, resource, digest, resource_id, created_at)
           VALUES ($1, $2, 'brands', sha256('x'), 'b', now() - make_interval(hours => $3))`,
          [t.id, key, hoursAgo],
        ),
      );
      return key;
    };
    const old = await record(25);
    const fresh = await record(23);
    // Even with this tenant's context, the worker sees and deletes only expired records.
    const visible = await withTenant(worker, t.id, () =>
      worker.query<{ key: string }>('SELECT key FROM admin_requests WHERE tenant_id = $1', [t.id]),
    );
    expect(visible.rows.map((r) => r.key)).toEqual([old]);
    const removed = await worker.query('DELETE FROM admin_requests WHERE key = $1', [fresh]);
    expect(removed.rowCount).toBe(0);
    await expect(
      worker.query('UPDATE admin_requests SET created_at = now() WHERE key = $1', [old]),
    ).rejects.toMatchObject({ code: '42501' });

    const result = await runCleanup(worker);
    expect(result.expiredRequestKeys).toBeGreaterThanOrEqual(1);
    const { rows } = await asOwner(t, () =>
      owner.query<{ key: string }>('SELECT key FROM admin_requests WHERE tenant_id = $1', [t.id]),
    );
    expect(rows.map((r) => r.key)).toEqual([fresh]);
  });

  it('runs concurrently in small batches without errors or double work', async () => {
    const t = await tenant(20);
    const visits = await Promise.all(
      Array.from({ length: 20 }, (_, i) => visit(t, i, { idleFor: 40 + i })),
    );
    const sessions: string[] = [];
    const host = visits[0] ?? '';
    for (let i = 0; i < 30; i++) sessions.push(await guest(t, host, 100 + i));

    const extra = await Promise.all(
      [0, 1, 2].map(async () => {
        const c = new pg.Client({ connectionString: workerUrl });
        await c.connect();
        return c;
      }),
    );
    try {
      const results = await Promise.all(
        [worker, ...extra].map((c) => runCleanup(c, { batchSize: 3, maxBatches: 50 })),
      );
      expect(results.every((r) => r.closedVisits >= 0 && r.deletedSessions >= 0)).toBe(true);
    } finally {
      await Promise.all(extra.map((c) => c.end()));
    }
    for (const id of visits) {
      const state = await visitState(t, id);
      expect(state?.closed_at).toEqual(state?.deadline);
    }
    for (const id of sessions) expect(await guestExists(t, id)).toBe(false);
  });

  it('skips a visit an order is holding and closes it on a later run', async () => {
    const t = await tenant();
    const idle = await visit(t, 0, { idleFor: 50 });
    const holder = new pg.Client({ connectionString: ownerUrl });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query("SELECT set_config('qr.tenant', $1, true)", [t.id]);
      await holder.query('SELECT 1 FROM visits WHERE id = $1 FOR UPDATE', [idle]);
      await runCleanup(worker);
      expect((await visitState(t, idle))?.closed_at).toBeNull();
      await holder.query('COMMIT');
    } finally {
      await holder.end();
    }
    await runCleanup(worker);
    expect((await visitState(t, idle))?.closed_at).not.toBeNull();
  });
});

describe('qr_worker role', () => {
  let t: Tenant;
  let openAuto: string;
  let idleAuto: string;
  let staff: string;
  let liveGuest: string;
  let expiredGuest: string;
  beforeAll(async () => {
    t = await tenant();
    openAuto = await visit(t, 0, { idleFor: 1 });
    idleAuto = await visit(t, 1, { idleFor: 120 });
    staff = await visit(t, 2, { mode: 'STAFF', idleFor: 600 });
    liveGuest = await guest(t, staff, -60);
    expiredGuest = await guest(t, staff, 5);
  });

  const denied = async (sql: string, params: unknown[] = []) =>
    expect(worker.query(sql, params)).rejects.toMatchObject({ code: '42501' });

  it('is a plain login role: no superuser, no BYPASSRLS, not qr_owner', async () => {
    const { rows } = await worker.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcanlogin: boolean;
      owner: boolean;
      runtime: boolean;
    }>(
      `SELECT rolsuper, rolbypassrls, rolcanlogin,
              pg_has_role('qr_worker', 'qr_owner', 'MEMBER') AS owner,
              pg_has_role('qr_worker', 'qr_runtime', 'MEMBER') AS runtime
       FROM pg_roles WHERE rolname = current_user`,
    );
    expect(rows[0]).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcanlogin: true,
      owner: false,
      runtime: false,
    });
  });

  it('reads only the columns it needs', async () => {
    await denied('SELECT * FROM visits');
    await denied('SELECT point_id FROM visits');
    await denied('SELECT token_hash FROM guests');
    await denied('SELECT visit_id FROM guests');
    for (const table of [
      'tenants',
      'settings',
      'service_points',
      'menu_items',
      'rounds',
      'lines',
      'line_selections',
      'option_groups',
      'option_choices',
      'outbox',
    ])
      await denied(`SELECT 1 FROM ${table}`);
  });

  it('sees only AUTO visits and expired sessions, even inside a tenant context', async () => {
    const ids = async () => {
      const visits = await worker.query<{ id: string }>(
        'SELECT id FROM visits WHERE id = ANY ($1)',
        [[openAuto, idleAuto, staff]],
      );
      const guests = await worker.query<{ id: string }>(
        'SELECT id FROM guests WHERE id = ANY ($1)',
        [[liveGuest, expiredGuest]],
      );
      return [...visits.rows, ...guests.rows].map((r) => r.id).sort();
    };
    const expected = [openAuto, idleAuto, expiredGuest].sort();
    expect(await ids()).toEqual(expected);
    await worker.query('BEGIN');
    try {
      await worker.query("SELECT set_config('qr.tenant', $1, true)", [t.id]);
      expect(await ids()).toEqual(expected);
    } finally {
      await worker.query('ROLLBACK');
    }
  });

  it('closes only idle AUTO visits, only at their deadline, and changes nothing else', async () => {
    const touched = await worker.query(
      'UPDATE visits SET closed_at = idle_deadline(last_activity_at, idle_minutes) WHERE id = ANY ($1)',
      [[openAuto, staff]],
    );
    expect(touched.rowCount).toBe(0);
    await denied('UPDATE visits SET closed_at = now() WHERE id = $1', [idleAuto]);
    await denied('UPDATE visits SET last_activity_at = now() WHERE id = $1', [idleAuto]);
    await denied('UPDATE visits SET mode = $2 WHERE id = $1', [idleAuto, 'STAFF']);
    await denied('DELETE FROM visits WHERE id = $1', [idleAuto]);
    await denied('INSERT INTO visits (tenant_id, id, point_id) VALUES ($1, $2, $3)', [
      t.id,
      randomUUID(),
      t.points[5]?.id,
    ]);
    expect((await visitState(t, idleAuto))?.closed_at).toBeNull();
  });

  it('learns only whether a session has rounds, through guest_has_rounds', async () => {
    const v = await visit(t, 3, { mode: 'STAFF' });
    const ordered = await guest(t, v, -60);
    await round(t, 3, v, ordered);
    const has = async (tenant: string, id: string) =>
      (await worker.query<{ has: boolean }>('SELECT guest_has_rounds($1, $2) AS has', [tenant, id]))
        .rows[0]?.has;
    expect(await has(t.id, ordered)).toBe(true);
    expect(await has(t.id, liveGuest)).toBe(false);
    expect(await has(randomUUID(), ordered)).toBe(false);
    const { rows } = await worker.query<{ owner: string; definer: boolean }>(
      `SELECT p.proowner::regrole::text AS owner, p.prosecdef AS definer FROM pg_proc AS p
       WHERE p.oid = 'public.guest_has_rounds(uuid, uuid)'::regprocedure`,
    );
    expect(rows[0]).toEqual({ owner: 'qr_directory', definer: true });
  });

  it('deletes only expired sessions and can never extend one', async () => {
    const live = await worker.query('DELETE FROM guests WHERE id = $1', [liveGuest]);
    expect(live.rowCount).toBe(0);
    await denied("UPDATE guests SET expires_at = now() + interval '1 day' WHERE id = $1", [
      expiredGuest,
    ]);
    await denied('TRUNCATE guests');
    await denied('DELETE FROM rounds');
    await denied('SELECT guest_id FROM rounds');
    await denied(
      'INSERT INTO outbox (tenant_id, id, event_type, payload) VALUES ($1, $2, $3, $4)',
      [t.id, randomUUID(), 'X', '{}'],
    );
    expect(await guestExists(t, liveGuest)).toBe(true);
    expect(await guestExists(t, expiredGuest)).toBe(true);
  });
});

describe('cleanup command against the lab database', () => {
  const lines = () => {
    const logged: string[] = [];
    return { logged, sink: (line: string) => logged.push(line) };
  };

  it('runs once and reports one JSON line', async () => {
    const { logged, sink } = lines();
    const code = await cleanupCommand({
      env: { QR_WORKER_DATABASE: workerUrl },
      out: sink,
      err: sink,
    });
    expect(code).toBe(EXIT.ok);
    expect(logged.map((line) => JSON.parse(line) as object)).toEqual([
      {
        time: expect.any(String),
        event: 'cleanup',
        closedVisits: expect.any(Number),
        deletedSessions: expect.any(Number),
        expiredRequestKeys: expect.any(Number),
        purgedFeedRows: expect.any(Number),
        purgedPaymentData: expect.any(Number),
      },
    ]);
  });

  it('exits 3 on a refused login and never logs the password', async () => {
    const wrong = new URL(workerUrl);
    wrong.password = 'wrong-password-' + randomUUID();
    const { logged, sink } = lines();
    const code = await cleanupCommand({
      env: { QR_WORKER_DATABASE: wrong.href },
      out: sink,
      err: sink,
    });
    expect(code).toBe(EXIT.connect);
    expect(logged.map((line) => JSON.parse(line) as object)).toEqual([
      {
        time: expect.any(String),
        event: 'cleanup_failed',
        stage: 'connect',
        error: {
          message: expect.stringContaining('password authentication failed'),
          code: '28P01',
        },
      },
    ]);
    expect(logged.join('')).not.toContain(wrong.password);
    expect(logged.join('')).not.toContain(new URL(workerUrl).password);
  });
});
