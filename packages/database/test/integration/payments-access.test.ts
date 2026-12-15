import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../../src/index.js';
import { asGuest, op, type Guest, type Json } from './operations-support.js';
import {
  BURGER,
  TEA,
  acceptedRound,
  capture,
  close,
  fingerprint,
  freshGuest,
  nextCredentialVersion,
  open,
  paymentRow,
  roundVersion,
  service,
  setAccount,
  sql,
  start,
  tableMate,
  world,
  type World,
} from './payments-support.js';
import { failure, inStaff } from './staff-support.js';
import { connect, withMigrationWindow } from './support.js';

/**
 * Who may do what with payments (docs/tahsilat.md "Roller", "G1 sözleşmesi"): the exact grants of
 * every ledger function and of the bridges, that no login role touches a ledger table, that each
 * role is refused the others' functions, and that every function and table keeps tenants apart.
 */

const GUEST = [
  'ledger.guest_bill(text)',
  'ledger.guest_cancel_payment(text,uuid)',
  'ledger.guest_check_payment(text,text)',
  'ledger.guest_payment(text,uuid)',
  'ledger.guest_payment_by_return(text,text)',
  'ledger.guest_start_payment(text,uuid,text,uuid,bigint,bytea,integer,boolean)',
  'ledger.payment_by_return(text)',
];
const STAFF = [
  'ledger.day_report(uuid,date)',
  'ledger.disable_payment_account(uuid,integer)',
  'ledger.list_findings(timestamp with time zone,uuid,integer,uuid,uuid,date,boolean)',
  'ledger.list_payment_accounts()',
  'ledger.list_payments(uuid,date,timestamp with time zone,uuid,integer,text[],uuid)',
  'ledger.list_refunds(uuid,date,timestamp with time zone,uuid,integer)',
  'ledger.payment_detail(uuid)',
  'ledger.record_manual_refund(uuid,integer,text,bigint,text,text)',
  'ledger.refund_detail(uuid)',
  'ledger.request_refund(uuid,integer,bigint,text)',
  'ledger.resolve_refund(uuid,integer,text,text)',
  'ledger.set_payment_account(text,text,bytea,integer,text,integer,text[])',
];
const SERVICE = [
  'ledger.claim_events(integer,integer)',
  'ledger.claim_payments(integer,integer)',
  'ledger.claim_reconciliation(integer,integer)',
  'ledger.claim_refunds(integer,integer)',
  'ledger.complete_refund(uuid,text,text,uuid)',
  'ledger.defer_claim(text,uuid,uuid)',
  'ledger.end_recheck(uuid,text,uuid)',
  'ledger.expire_prepaid_rounds(integer)',
  'ledger.find_payment(uuid,text)',
  'ledger.mark_event(uuid,text,text,text,bigint,text,text,timestamp with time zone,uuid)',
  'ledger.mark_reconciled(uuid,uuid,date)',
  'ledger.mark_session_opened(uuid,text,jsonb,uuid)',
  'ledger.reconcile_window(uuid,timestamp with time zone,timestamp with time zone)',
  'ledger.record_finding(uuid,text,text,uuid,uuid,text,date,jsonb)',
  'ledger.record_outcome(uuid,text,bigint,text,text,timestamp with time zone,uuid,uuid)',
  'ledger.record_outcome(uuid,text,bigint,text,text,timestamp with time zone,uuid,uuid,integer)',
  'ledger.release_refund(uuid,uuid)',
];
const HOOKS = ['ledger.hook_account(uuid)', 'ledger.hook_record(uuid,bytea,bytea,integer)'];
/**
 * qr_owner's own code (the debt definitions, the bill, the guest ETag) and the platform switches
 * (qr_platform's, inherited).
 */
const OWNER = [
  'ledger.branch_has_unsettled(uuid,uuid)',
  'ledger.guest_payments_token(uuid,uuid)',
  'ledger.round_held(uuid,uuid)',
  'ledger.round_refunded(uuid,uuid)',
  'ledger.set_platform_switch(text,boolean)',
  'ledger.visit_paying(uuid,uuid)',
];
const BRIDGES = [
  'ledger_day_orders(uuid,uuid,date)',
  'ledger_guest(text,boolean)',
  'ledger_outbox(uuid,text,jsonb,text)',
  'ledger_payment_shares(uuid,uuid)',
  'ledger_point_payment(uuid,uuid)',
  'ledger_reject_round(uuid,uuid,text)',
  'ledger_round_visit(uuid,uuid)',
  'ledger_rounds(uuid,uuid,boolean)',
  'ledger_settle(uuid,uuid,uuid,bigint,boolean,timestamp with time zone,date)',
  'ledger_touch_round(uuid,uuid,integer)',
  'ledger_try_visit(uuid,uuid)',
  'ledger_visit(uuid,uuid,boolean)',
];
const LOGIN_ROLES = [
  'qr_owner',
  'qr_runtime',
  'qr_staff',
  'qr_worker',
  'qr_mailer',
  'qr_payments',
  'qr_hooks',
] as const;
const LEDGER_TABLES = [
  'ledger.payment_accounts',
  'ledger.payment_events',
  'ledger.payment_holds',
  'ledger.payments',
  'ledger.platform_settings',
  'ledger.reconciliation_findings',
  'ledger.refund_allocations',
  'ledger.refunds',
];

let w: World;
let roles: Record<string, pg.Client>;
let paid: { g: Guest; round: string; payment: Json };
beforeAll(async () => {
  w = await world();
  roles = {
    qr_owner: w.owner,
    qr_runtime: w.runtime,
    qr_staff: w.staff,
    qr_worker: w.worker,
    qr_mailer: await connect(w.db.mailer),
    qr_payments: w.payments,
    qr_hooks: w.hooks,
  };
  w.extra.push(roles.qr_mailer!);
  // One captured payment of tenant a, with a voided burger (a refund debt).
  const g = await freshGuest(w);
  const round = await acceptedRound(w, g, [TEA, BURGER]);
  const p = await start(w, g, 'TABLE');
  await open(w, p.id, 'sim-' + randomUUID());
  await capture(w, p.id, 25000);
  paid = { g, round, payment: await paymentRow(w, p.id) };
}, 60_000);
afterAll(async () => {
  await close(w);
});

/**
 * Role memberships are cluster-wide, and other test files open the migration window (qr_owner
 * then inherits the definer roles) while this one runs: checks of what a role may do hold the
 * window lock without opening it, so they see the production state.
 */
const closed = (fn: () => Promise<void>) => () => withMigrationWindow(fn, false);

const executable = async (role: string, schema: string) =>
  (
    await sql<{ fn: string }>(
      w,
      `SELECT p.oid::regprocedure::text AS fn FROM pg_proc p
       WHERE p.pronamespace = $2::regnamespace AND has_function_privilege($1, p.oid, 'EXECUTE')
       ORDER BY 1`,
      [role, schema],
    )
  ).map((r) => r.fn);

describe('grants', () => {
  it(
    'give each login role exactly its ledger functions',
    closed(async () => {
      const got: Record<string, string[]> = {};
      for (const role of LOGIN_ROLES) got[role] = await executable(role, 'ledger');
      expect(got).toEqual({
        qr_owner: OWNER,
        qr_runtime: GUEST,
        qr_staff: STAFF,
        qr_worker: ['ledger.purge_payment_data(integer)'],
        qr_mailer: [],
        qr_payments: SERVICE,
        qr_hooks: HOOKS,
      });
      // The bridges are qr_ledger's alone; qr_directory needs visit_paying for visit_busy.
      for (const fn of BRIDGES) {
        const holders = await sql<{ role: string }>(
          w,
          `SELECT r.rolname AS role FROM pg_roles r
         WHERE r.rolname LIKE 'qr\\_%' AND has_function_privilege(r.oid, $1::regprocedure, 'EXECUTE')
           AND NOT pg_has_role(r.oid, 'qr_owner', 'USAGE') ORDER BY 1`,
          ['public.' + fn],
        );
        expect({ fn, holders: holders.map((h) => h.role) }).toEqual({ fn, holders: ['qr_ledger'] });
      }
      expect(await executable('qr_directory', 'ledger')).toEqual([
        'ledger.visit_paying(uuid,uuid)',
      ]);
      // The rounds waiting for payment in every tenant: qr_directory's (the owner, the one role
      // that reads rounds across tenants), called by ledger code alone.
      const waiting = await sql<{ role: string }>(
        w,
        `SELECT r.rolname AS role FROM pg_roles r
         WHERE r.rolname LIKE 'qr\\_%'
           AND has_function_privilege(r.oid, 'public.ledger_waiting_rounds(integer)', 'EXECUTE')
           AND NOT pg_has_role(r.oid, 'qr_owner', 'USAGE') ORDER BY 1`,
      );
      expect(waiting.map((h) => h.role)).toEqual(['qr_directory', 'qr_ledger']);
    }),
  );

  it(
    'give the payments service and the hooks nothing in schemas public and identity',
    closed(async () => {
      for (const role of ['qr_payments', 'qr_hooks'])
        for (const schema of ['public', 'identity'])
          expect({ role, schema, fns: await executable(role, schema) }).toEqual({
            role,
            schema,
            fns: [],
          });
    }),
  );

  it(
    'give no login role any right on a ledger table: they read and write through functions',
    closed(async () => {
      for (const role of LOGIN_ROLES)
        for (const table of LEDGER_TABLES) {
          const rights = await sql<{ any: boolean }>(
            w,
            `SELECT has_table_privilege($1, $2,
             'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS any`,
            [role, table],
          );
          expect({ role, table, any: rights[0]!.any }).toEqual({ role, table, any: false });
          expect(await failure(roles[role]!.query(`SELECT 1 FROM ${table} LIMIT 1`))).toMatchObject(
            {
              code: '42501',
            },
          );
        }
      // qr_payments may not write a provider share or anything else of the order tables itself.
      expect(
        await failure(w.payments.query('SELECT 1 FROM round_settlements LIMIT 1')),
      ).toMatchObject({ code: '42501' });
    }),
  );

  it(
    'refuse each role the functions of the others',
    closed(async () => {
      const calls: Record<string, [string, unknown[]]> = {
        guest: ["ledger.guest_bill('x')", []],
        returnPage: ["ledger.payment_by_return('x')", []],
        staff: ['ledger.list_payment_accounts()', []],
        refundDetail: ['ledger.refund_detail($1)', [randomUUID()]],
        service: ['ledger.claim_payments(1)', []],
        hooks: ['ledger.hook_account($1)', [randomUUID()]],
        worker: ['ledger.purge_payment_data(1)', []],
        live: ["ledger.set_platform_switch('payments.liveEnabled', true)", []],
        settle: ["record_manual_settlement($1, 1, 'CASH', 1)", [randomUUID()]],
        bridge: ['ledger_rounds($1, $2, false)', [randomUUID(), randomUUID()]],
      };
      const allowed: Record<string, string[]> = {
        // qr_owner owns the bridges and record_manual_settlement (which asks for a staff session).
        qr_owner: ['live', 'bridge', 'settle'],
        qr_runtime: ['guest', 'returnPage'],
        qr_staff: ['staff', 'settle', 'refundDetail'],
        qr_worker: ['worker'],
        qr_mailer: [],
        qr_payments: ['service'],
        qr_hooks: ['hooks'],
      };
      for (const role of LOGIN_ROLES)
        for (const [name, [call, params]] of Object.entries(calls)) {
          if (allowed[role]!.includes(name)) continue;
          const client = roles[role]!;
          await client.query('BEGIN');
          try {
            const result = await failure(client.query(`SELECT ${call}`, params));
            expect({ role, name, result }).toEqual({ role, name, result: { code: '42501' } });
          } finally {
            await client.query('ROLLBACK');
          }
        }
    }),
  );

  it(
    'bind the service and hook functions to their session, not to a role taken on',
    closed(async () => {
      // A superuser that takes qr_payments' rights (SET ROLE) still is not the payments service.
      await w.su.query('BEGIN');
      try {
        await w.su.query('SET LOCAL ROLE qr_payments');
        expect(await failure(w.su.query('SELECT * FROM ledger.claim_payments(1)'))).toEqual({
          code: '42501',
        });
      } finally {
        await w.su.query('ROLLBACK');
      }
      await w.su.query('BEGIN');
      try {
        await w.su.query('SET LOCAL ROLE qr_hooks');
        expect(await failure(w.su.query('SELECT ledger.hook_account($1)', [w.accounts.a]))).toEqual(
          {
            code: '42501',
          },
        );
      } finally {
        await w.su.query('ROLLBACK');
      }
      // Only a qr_payments session writes a provider share, even for the table's owner.
      const g = await freshGuest(w);
      const round = await acceptedRound(w, g, [TEA]);
      expect(
        await failure(
          withTenant(w.owner, w.a.tenantId, () =>
            w.owner.query(
              `INSERT INTO round_settlements (tenant_id, round_id, visit_id, method, amount_minor,
               source, payment_id)
             VALUES ($1, $2, $3, 'ONLINE', 100, 'PROVIDER', $4)`,
              [w.a.tenantId, round, g.visit, paid.payment.id],
            ),
          ),
        ),
      ).toEqual({ code: '42501', constraint: 'round_settlements_provider_guard' });
    }),
  );

  it('let the hooks endpoint learn an account’s provider and store a body, nothing more', async () => {
    expect(
      (await w.hooks.query('SELECT ledger.hook_account($1) AS p', [w.accounts.b])).rows[0].p,
    ).toBe('SIMULATOR');
    expect(
      (await w.hooks.query('SELECT ledger.hook_account($1) AS p', [randomUUID()])).rows[0].p,
    ).toBeNull();
    const digest = randomBytes(32);
    const record = (account: string) =>
      w.hooks
        .query('SELECT ledger.hook_record($1, $2, $3, 1) AS r', [account, digest, randomBytes(40)])
        .then((r) => r.rows[0].r as string | null);
    expect(await record(w.accounts.b)).toBe('STORED');
    expect(await record(w.accounts.b)).toBe('DUPLICATE');
    expect(await record(randomUUID())).toBeNull();
    const stored = await sql(
      w,
      'SELECT tenant_id, state FROM ledger.payment_events WHERE digest = $1',
      [digest],
    );
    expect(stored).toEqual([{ tenant_id: w.b.tenantId, state: 'RECEIVED' }]);
  });

  it(
    'let qr_platform alone allow LIVE accounts',
    closed(async () => {
      // Decision 59: a real provider is off until its adapter exists (its own switch).
      for (const mode of ['TEST', 'LIVE'])
        expect(await failure(setAccount(w, w.as.owner, 'IYZICO', mode))).toEqual({
          code: '23514',
          constraint: 'payment_accounts_provider_disabled',
        });
      await w.owner.query("SELECT ledger.set_platform_switch('payments.iyzicoEnabled', true)");
      expect(await failure(setAccount(w, w.as.owner, 'IYZICO', 'LIVE'))).toEqual({
        code: '23514',
        constraint: 'payment_accounts_live_disabled',
      });
      expect(await failure(setAccount(w, w.as.owner, 'SIMULATOR', 'LIVE'))).toMatchObject({
        code: '23514',
      });
      // qr_owner holds qr_platform's right (inherited); nobody else.
      expect(
        (
          await w.owner.query(
            "SELECT ledger.set_platform_switch('payments.liveEnabled', true) AS r",
          )
        ).rows[0].r,
      ).toBe(true);
      try {
        const live = await setAccount(w, w.as.owner, 'IYZICO', 'LIVE');
        expect(live).toMatchObject({ provider: 'IYZICO', mode: 'LIVE', credentialPurged: false });
        expect(live).not.toHaveProperty('credential');
        // A new active account disabled the simulator; switch back for the other tests.
        const back = await setAccount(w, w.as.owner);
        w.accounts.a = back.id;
      } finally {
        await w.owner.query("SELECT ledger.set_platform_switch('payments.liveEnabled', false)");
        await w.owner.query("SELECT ledger.set_platform_switch('payments.iyzicoEnabled', false)");
      }
    }),
  );
});

describe('payment accounts', () => {
  it('rotate the credential of the active account, or replace the account; never show it', async () => {
    const before = (
      await op<Json[]>(w.staff, w.as.otherOwner, 'ledger.list_payment_accounts()')
    ).find((x) => x.disabledAt === null)!;
    const version = nextCredentialVersion();
    const rotated = await op(
      w.staff,
      w.as.otherOwner,
      "ledger.set_payment_account('SIMULATOR', 'TEST', $1, 2, $2, $3, '{name,email}')",
      [randomBytes(48), fingerprint(), version],
    );
    expect(rotated).toMatchObject({
      id: before.id,
      keyVersion: 2,
      credentialVersion: version,
      buyerFields: ['name', 'email'],
      version: before.version + 1,
    });
    expect(JSON.stringify(rotated)).not.toMatch(/credential"/);
    // Finding 10: a credential sealed under an older (or the same) version cannot be written back.
    for (const old of [version, version - 1, before.credentialVersion as number])
      expect(
        await failure(
          op(
            w.staff,
            w.as.otherOwner,
            "ledger.set_payment_account('SIMULATOR', 'TEST', $1, 2, $2, $3)",
            [randomBytes(48), fingerprint(), old],
          ),
        ),
      ).toEqual({ code: '23514', constraint: 'payment_accounts_credential_version' });
    // A manager may not; a bad fingerprint, key version or a simulator in LIVE are refused.
    expect(
      await failure(
        op(
          w.staff,
          w.as.manager,
          "ledger.set_payment_account('SIMULATOR', 'TEST', $1, 1, $2, $3)",
          [randomBytes(8), fingerprint(), nextCredentialVersion()],
        ),
      ),
    ).toEqual({ code: '42501' });
    const next = nextCredentialVersion;
    for (const [args, constraint] of [
      [['SIMULATOR', 'TEST', randomBytes(8), 1, 'x', next(), []], 'payment_accounts_fingerprint'],
      [
        ['SIMULATOR', 'TEST', randomBytes(8), 0, fingerprint(), next(), []],
        'payment_accounts_key_version',
      ],
      [
        ['STRIPE', 'TEST', randomBytes(8), 1, fingerprint(), next(), []],
        'payment_accounts_provider',
      ],
      [['SIMULATOR', 'TEST', null, 1, fingerprint(), next(), []], 'payment_accounts_credential'],
      [
        ['SIMULATOR', 'TEST', randomBytes(8), 1, fingerprint(), null, []],
        'payment_accounts_credential_version',
      ],
      [
        ['SIMULATOR', 'TEST', randomBytes(8), 1, fingerprint(), next(), ['password']],
        'payment_accounts_buyer_fields',
      ],
      [
        ['SIMULATOR', 'TEST', randomBytes(8), 1, fingerprint(), next(), null],
        'payment_accounts_buyer_fields',
      ],
    ] as const)
      expect(
        await failure(
          op(w.staff, w.as.otherOwner, 'ledger.set_payment_account($1, $2, $3, $4, $5, $6, $7)', [
            ...args,
          ]),
        ),
      ).toMatchObject({ constraint });
    // Disabling: by its version, once.
    expect(
      await failure(
        op(w.staff, w.as.otherOwner, 'ledger.disable_payment_account($1, $2)', [
          rotated.id,
          rotated.version - 1,
        ]),
      ),
    ).toEqual({ code: '23514', constraint: 'payment_accounts_version' });
    const off = await op(w.staff, w.as.otherOwner, 'ledger.disable_payment_account($1, $2)', [
      rotated.id,
      rotated.version,
    ]);
    expect(off.disabledAt).not.toBeNull();
    // No active account: a guest of b cannot pay online.
    const g = await freshGuest(w, w.b);
    await acceptedRound(w, g, [TEA], w.as.otherOwner);
    expect(await failure(start(w, g, 'TABLE'))).toEqual({
      code: '23514',
      constraint: 'payments_online_disabled',
    });
    w.accounts.b = (await setAccount(w, w.as.otherOwner)).id;
    // 0013: city and country are buyer fields (eight in all); an unknown name still is not.
    const eight = [
      'name',
      'surname',
      'email',
      'phone',
      'identityNumber',
      'address',
      'city',
      'country',
    ];
    const all = await op(
      w.staff,
      w.as.otherOwner,
      'ledger.set_payment_account($1, $2, $3, 1, $4, $5, $6)',
      ['SIMULATOR', 'TEST', randomBytes(48), fingerprint(), nextCredentialVersion(), eight],
    );
    expect(all).toMatchObject({ id: w.accounts.b, buyerFields: eight });
    for (const fields of [
      ['city', 'fax'],
      [...eight, 'name'],
      ['country', null],
    ])
      expect(
        await failure(
          op(w.staff, w.as.otherOwner, 'ledger.set_payment_account($1, $2, $3, 1, $4, $5, $6)', [
            'SIMULATOR',
            'TEST',
            randomBytes(48),
            fingerprint(),
            nextCredentialVersion(),
            fields,
          ]),
        ),
      ).toMatchObject({ constraint: 'payment_accounts_buyer_fields' });
    // Back to an account that requires nothing of the buyer, for the tests that follow.
    w.accounts.b = (await setAccount(w, w.as.otherOwner)).id;
  });
});

describe('tenants', () => {
  it('see nothing of each other through any staff function', async () => {
    const other = w.as.otherOwner;
    const call = (fn: string, params: unknown[]) => op(w.staff, other, fn, params);
    const { payment, round } = paid;
    expect(await call('ledger.payment_detail($1)', [payment.id])).toBeNull();
    expect(
      await call("ledger.request_refund($1, $2, 100, 'x')", [payment.id, payment.version]),
    ).toBeNull();
    expect(
      await call("ledger.record_manual_refund($1, $2, 'CASH', 100, 'x')", [
        round,
        await roundVersion(w, round),
      ]),
    ).toBeNull();
    // Since G3 the list carries the branch's feed position and business day: another tenant's
    // branch has none, so nothing at all (as day_report).
    expect(await call('ledger.list_payments($1)', [payment.branch_id])).toBeNull();
    expect(await call('ledger.list_refunds($1)', [payment.branch_id])).toEqual({
      items: [],
      next: null,
    });
    expect(await call('ledger.day_report($1, current_date)', [payment.branch_id])).toBeNull();
    expect(await call('ledger.disable_payment_account($1, 1)', [w.accounts.a])).toBeNull();
    const accounts = await call('ledger.list_payment_accounts()', []);
    expect(accounts.map((x: Json) => x.id)).not.toContain(w.accounts.a);
    // And tenant a sees its own.
    expect(await op(w.staff, w.as.owner, 'ledger.payment_detail($1)', [payment.id])).toMatchObject({
      id: payment.id,
      state: 'CAPTURED',
    });
  });

  it('see nothing of each other through any guest function', async () => {
    const stranger = await freshGuest(w, w.b);
    const { payment, round } = paid;
    const call = (fn: string, params: unknown[]) => asGuest(w.runtime, stranger, fn, params);
    expect(await call('ledger.guest_payment($1, $2)', [stranger.hash, payment.id])).toBeNull();
    expect(
      await call('ledger.guest_payment_by_return($1, $2)', [stranger.hash, payment.return_code]),
    ).toBeNull();
    expect(
      await call('ledger.guest_cancel_payment($1, $2)', [stranger.hash, payment.id]),
    ).toBeNull();
    expect(
      await call('ledger.guest_check_payment($1, $2)', [stranger.hash, payment.return_code]),
    ).toBeNull();
    expect(
      await call("ledger.guest_start_payment($1, $2, 'ROUND', $3)", [
        stranger.hash,
        randomUUID(),
        round,
      ]),
    ).toBeNull();
    // A's session under b's tenant context: nothing (the session is looked up in the context).
    const g = paid.g;
    expect(
      (
        await withTenant(w.runtime, w.b.tenantId, () =>
          w.runtime.query('SELECT ledger.guest_bill($1) AS r', [g.hash]),
        )
      ).rows[0].r,
    ).toBeNull();
    // Another guest of the same visit sees the payment (the bill is the table's) but cannot
    // cancel it (decision 57: only the guest who started it); one of another visit of the same
    // tenant does not even see it.
    const sameTable = await tableMate(w, paid.g);
    expect(sameTable.visit).toBe(paid.g.visit);
    expect(
      await asGuest(w.runtime, sameTable, 'ledger.guest_payment($1, $2)', [
        sameTable.hash,
        payment.id,
      ]),
    ).toMatchObject({ id: payment.id });
    expect(
      await asGuest(w.runtime, sameTable, 'ledger.guest_cancel_payment($1, $2)', [
        sameTable.hash,
        payment.id,
      ]),
    ).toBeNull();
    const neighbour = await freshGuest(w);
    expect(
      await asGuest(w.runtime, neighbour, 'ledger.guest_payment($1, $2)', [
        neighbour.hash,
        payment.id,
      ]),
    ).toBeNull();
  });

  it('answer a return code without a session with the payment’s state alone, and no oracle', async () => {
    const byCode = async (code: unknown, tenant?: string) => {
      const call = () =>
        w.runtime
          .query('SELECT ledger.payment_by_return($1) AS r', [code])
          .then((r) => r.rows[0].r);
      return tenant ? withTenant(w.runtime, tenant, call) : call();
    };
    // A payment of tenant a, captured: what the return page shows without a session.
    const { payment } = paid;
    const seen = await byCode(payment.return_code);
    expect(seen).toEqual({
      state: 'CAPTURED',
      amountMinor: Number(payment.amount_minor),
      currency: 'TRY',
      expiresAt: expect.any(String),
      version: expect.any(Number),
    });
    // Its own tenant's context does not change the answer.
    expect(await byCode(payment.return_code, w.a.tenantId)).toEqual(seen);
    // An older payment (created more than 24 hours ago), an unknown code, a malformed one and,
    // in another tenant's context, a's code: all the same NULL.
    const g = await freshGuest(w);
    await acceptedRound(w, g, [TEA]);
    const old = await start(w, g, 'TABLE', { amount: 1000 });
    await capture(w, old.id, 1000);
    await w.su.query('BEGIN');
    try {
      await w.su.query("SET LOCAL session_replication_role = 'replica'");
      await w.su.query(
        `UPDATE ledger.payments SET created_at = now() - interval '25 hours',
           expires_at = now() - interval '24 hours' WHERE id = $1`,
        [old.id],
      );
      await w.su.query('COMMIT');
    } catch (error) {
      await w.su.query('ROLLBACK');
      throw error;
    }
    const unknown = randomBytes(32).toString('base64url');
    for (const [name, code, tenant] of [
      ['old', old.returnCode, undefined],
      ['unknown', unknown, undefined],
      ['malformed', 'short', undefined],
      ['empty', '', undefined],
      ['null', null, undefined],
      ['other tenant', payment.return_code, w.b.tenantId],
    ] as const)
      expect({ name, r: await byCode(code, tenant) }).toEqual({ name, r: null });
    // Setting the lookup by hand shows a guest function of another visit nothing more.
    const stranger = await freshGuest(w, w.b);
    const forged = await withTenant(w.runtime, w.b.tenantId, async () => {
      await w.runtime.query("SELECT set_config('ledger.return_lookup', $1, true)", [
        payment.return_code,
      ]);
      return (
        await w.runtime.query('SELECT ledger.guest_payment_by_return($1, $2) AS r', [
          stranger.hash,
          payment.return_code,
        ])
      ).rows[0].r;
    });
    expect(forged).toBeNull();
    // A PENDING payment: the service is asked to check it now, at most once per 30 seconds.
    const h = await freshGuest(w);
    await acceptedRound(w, h, [TEA]);
    const pending = await start(w, h, 'TABLE', { amount: 1000 });
    await open(w, pending.id, 'sim-' + randomUUID());
    expect(await byCode(pending.returnCode)).toMatchObject({ state: 'PENDING' });
    const first = (await paymentRow(w, pending.id)).check_requested_at;
    expect(first).not.toBeNull();
    expect(await byCode(pending.returnCode)).toMatchObject({ state: 'PENDING' });
    expect((await paymentRow(w, pending.id)).check_requested_at).toEqual(first);
    // Only the guest API's role may call it (qr_owner: the grants test, with the window closed).
    for (const role of LOGIN_ROLES.filter((r) => r !== 'qr_runtime' && r !== 'qr_owner')) {
      const client = roles[role]!;
      expect({
        role,
        result: await failure(
          client.query('SELECT ledger.payment_by_return($1)', [payment.return_code]),
        ),
      }).toEqual({ role, result: { code: '42501' } });
    }
  });

  it('keep every ledger row in its tenant under the row policies of qr_ledger', async () => {
    // Run as qr_ledger's policies see it: the superuser takes qr_ledger in a tenant context.
    const counts = async (tenant: string | null) => {
      await w.su.query('BEGIN');
      try {
        if (tenant) await w.su.query("SELECT set_config('qr.tenant', $1, true)", [tenant]);
        await w.su.query('SET LOCAL ROLE qr_ledger');
        const result: Record<string, string> = {};
        for (const table of LEDGER_TABLES.filter((t) => t !== 'ledger.platform_settings')) {
          const { rows } = await w.su.query(
            `SELECT count(*) FILTER (WHERE tenant_id <> $1) AS foreign FROM ${table}`,
            [tenant ?? randomUUID()],
          );
          result[table] = rows[0].foreign;
        }
        return result;
      } finally {
        await w.su.query('ROLLBACK');
      }
    };
    const none = Object.fromEntries(
      LEDGER_TABLES.filter((t) => t !== 'ledger.platform_settings').map((t) => [t, '0']),
    );
    expect(await counts(w.a.tenantId)).toEqual(none);
    expect(await counts(w.b.tenantId)).toEqual(none);
    expect(await counts(null)).toEqual(none);
  });

  it('keep the service across tenants, and each call inside the tenant of its row', async () => {
    // Staff of b cannot reach a's account; the service finds payments of both.
    const found = await service<Json>(
      w,
      '(SELECT to_jsonb(x) FROM ledger.find_payment($1, $2) AS x)',
      [paid.payment.account_id, paid.payment.order_code],
    );
    expect(found).toMatchObject({ payment_id: paid.payment.id, tenant_id: w.a.tenantId });
    // A staff session never selects a tenant by qr.tenant, a forged one included.
    const forged = await inStaff(w.staff, w.as.otherOwner.token, async () => {
      await w.staff.query("SELECT set_config('qr.tenant', $1, true)", [w.a.tenantId]);
      return (await w.staff.query('SELECT ledger.payment_detail($1) AS r', [paid.payment.id]))
        .rows[0].r;
    });
    expect(forged).toBeNull();
  });
});
