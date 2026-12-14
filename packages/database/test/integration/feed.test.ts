import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, writeTenant, type WrittenTenant } from '../../src/index.js';
import {
  BURGER,
  TEA,
  guestAt,
  insertRound,
  opsTenant,
  pointOf,
  type Json,
} from './operations-support.js';
import { firstOwner, inStaff, login, type Login } from './staff-support.js';
import { connect, migrateScratch, scratchDatabase, type Scratch } from './support.js';

/**
 * The branch change feed (0009_operations.sql): numbers are given at commit, per branch, so they
 * run 1..N without gaps whatever rolls back, and a reader that follows `seq` never skips a row
 * committed late. A plain sequence fails both: rolled-back rows leave holes, and a row numbered
 * early but committed late appears behind a reader that already moved past it.
 */
const WRITERS = 20;
const TRANSACTIONS = 1000;
/** Every tenth transaction rolls back. */
const rollsBack = (i: number) => i % 10 === 0;

let db: Scratch;
let owner: pg.Client;
let runtimeUrl: string;
const tenants: { t: WrittenTenant; branch: string; reader: pg.Client; who: Login }[] = [];

beforeAll(async () => {
  db = await scratchDatabase();
  await migrateScratch(db);
  owner = await connect(db.owner);
  runtimeUrl = db.runtime;
  for (const name of ['c', 'd']) {
    const t = await writeTenant(owner, opsTenant(name));
    const reader = await connect(db.staff);
    const who = await login(reader, await firstOwner(owner, t.tenantId));
    tenants.push({ t, branch: pointOf(t, 0).branchId, reader, who });
  }
}, 60_000);
afterAll(async () => {
  for (const { reader } of tenants) await reader.end();
  await owner?.end();
  await db?.drop();
});

const read = (r: (typeof tenants)[number], after: number) =>
  inStaff(r.reader, r.who.token, async () => {
    const { rows } = await r.reader.query<{ f: Json }>('SELECT feed_read($1, $2, 500) AS f', [
      r.branch,
      after,
    ]);
    return rows[0]!.f;
  });

describe('the branch feed', () => {
  it(`numbers ${TRANSACTIONS} transactions of ${WRITERS} connections without gaps, and readers miss nothing`, async () => {
    const start = await Promise.all(tenants.map(async (r) => (await read(r, 1e9)).seq as number));
    const writers = await Promise.all(Array.from({ length: WRITERS }, () => connect(db.owner)));
    let writing = true;
    const committed = [0, 0];
    const violations: string[] = [];

    // Each reader follows its branch the way a screen does: from its last seq.
    const readers = tenants.map(async (r, index) => {
      let cursor = start[index]!;
      let seen = 0;
      const poll = async () => {
        const page = await read(r, cursor);
        if (page.reset) violations.push(`reset at ${cursor}`);
        for (const event of page.events as Json[]) {
          if (event.seq !== cursor + 1) violations.push(`expected ${cursor + 1}, got ${event.seq}`);
          cursor = event.seq;
          seen++;
        }
        return (page.events as Json[]).length;
      };
      while (writing) await poll();
      while ((await poll()) > 0);
      return { cursor, seen };
    });

    let next = 0;
    await Promise.all(
      writers.map(async (client) => {
        for (let i = next++; i < TRANSACTIONS; i = next++) {
          const index = i % 2;
          const { t, branch } = tenants[index]!;
          const rows = 1 + (i % 3);
          try {
            await withTenant(client, t.tenantId, async () => {
              await client.query(
                `INSERT INTO branch_feed (tenant_id, branch_id, kind, entity_id)
                   SELECT $1, $2, 'STOCK', $3 || '-' || n FROM generate_series(1, $4) AS n`,
                [t.tenantId, branch, 'w' + i, rows],
              );
              // Commit in another order than the rows were written.
              await client.query('SELECT pg_sleep(random() * 0.004)');
              if (rollsBack(i)) throw new Error('rollback');
            });
            committed[index]! += rows;
          } catch (error) {
            if ((error as Error).message !== 'rollback') throw error;
          }
        }
      }),
    );
    writing = false;
    const followed = await Promise.all(readers);
    await Promise.all(writers.map((client) => client.end()));

    expect(violations).toEqual([]);
    for (const [index, r] of tenants.entries()) {
      expect(followed[index]).toEqual({
        cursor: start[index]! + committed[index]!,
        seen: committed[index]!,
      });
      const { rows } = await withTenant(owner, r.t.tenantId, () =>
        owner.query<{ n: number }>(
          'SELECT seq::int AS n FROM branch_feed WHERE branch_id = $1 ORDER BY seq',
          [r.branch],
        ),
      );
      expect(rows.map((row) => row.n)).toEqual(
        Array.from({ length: rows.length }, (_, i) => i + 1),
      );
      expect(rows.length).toBe(start[index]! + committed[index]!);
    }
  }, 180_000);

  it(`numbers the rows of real orders (deferred release, tickets, round numbers) the same way`, async () => {
    const start = await Promise.all(tenants.map(async (r) => (await read(r, 1e9)).seq as number));
    const ORDERS = 200;
    const writers = await Promise.all(Array.from({ length: WRITERS }, () => connect(runtimeUrl)));
    // One guest per writer and tenant, each at a point of its own (a visit serialises its rounds).
    const guests = await Promise.all(
      writers.map(async (_, w) => [
        await guestAt(owner, tenants[0]!.t, w),
        await guestAt(owner, tenants[1]!.t, w),
      ]),
    );
    let writing = true;
    const violations: string[] = [];
    const readers = tenants.map(async (r, index) => {
      let cursor = start[index]!;
      const poll = async () => {
        const page = await read(r, cursor);
        if (page.reset) violations.push(`reset at ${cursor}`);
        for (const event of page.events as Json[]) {
          if (event.seq !== cursor + 1) violations.push(`expected ${cursor + 1}, got ${event.seq}`);
          cursor = event.seq;
        }
        return (page.events as Json[]).length;
      };
      while (writing) await poll();
      while ((await poll()) > 0);
      return cursor;
    });
    let next = 0;
    const placed = [0, 0];
    await Promise.all(
      writers.map(async (client, w) => {
        for (let i = next++; i < ORDERS; i = next++) {
          const g = guests[w]![i % 2]!;
          const index = i % 2;
          try {
            await withTenant(client, g.tenant, async () => {
              // Accepted at commit by the deferred release_round: tickets, events, the number.
              await insertRound(client, g, { approval: false, lines: [TEA, BURGER] });
              await client.query('SELECT pg_sleep(random() * 0.004)');
              if (rollsBack(i)) throw new Error('rollback');
            });
            placed[index]!++;
          } catch (error) {
            if ((error as Error).message !== 'rollback') throw error;
          }
        }
      }),
    );
    writing = false;
    const followed = await Promise.all(readers);
    await Promise.all(writers.map((client) => client.end()));

    expect(violations).toEqual([]);
    expect(placed[0]! + placed[1]!).toBe(ORDERS - ORDERS / 10);
    for (const [index, r] of tenants.entries()) {
      const seqs = await withTenant(owner, r.t.tenantId, () =>
        owner.query<{ n: number }>(
          'SELECT seq::int AS n FROM branch_feed WHERE branch_id = $1 ORDER BY seq',
          [r.branch],
        ),
      );
      expect(seqs.rows.map((row) => row.n)).toEqual(
        Array.from({ length: seqs.rows.length }, (_, i) => i + 1),
      );
      expect(followed[index]).toBe(seqs.rows.length);
      // Each committed order: its round, two tickets and the round's acceptance.
      expect(seqs.rows.length - start[index]!).toBe(placed[index]! * 4);
      const numbers = await withTenant(owner, r.t.tenantId, () =>
        owner.query<{ n: number }>(
          'SELECT number AS n FROM rounds WHERE branch_id = $1 ORDER BY number',
          [r.branch],
        ),
      );
      expect(numbers.rows.map((row) => row.n)).toEqual(
        Array.from({ length: placed[index]! }, (_, i) => i + 1),
      );
    }
  }, 180_000);
});
