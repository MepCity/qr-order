import { describe, expect, it } from 'vitest';
import { CLEANUP_DEFAULTS, runCleanup, type Queryable } from '../../src/cleanup.js';

/** Answers each statement with the next row count; records what was asked. */
function fakeDb(counts: number[]) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const db: Queryable = {
    query(sql, values) {
      calls.push({ sql, values });
      return Promise.resolve({ rowCount: counts.shift() ?? 0 });
    },
  };
  return { db, calls };
}

describe('runCleanup', () => {
  it('repeats a phase while batches come back full, then moves on', async () => {
    const { db, calls } = fakeDb([2, 2, 1, 2, 0, 2, 1, 2, 2, 0, 2, 1]);
    expect(await runCleanup(db, { batchSize: 2 })).toEqual({
      closedVisits: 5,
      deletedSessions: 2,
      expiredRequestKeys: 3,
      purgedFeedRows: 4,
      purgedPaymentData: 3,
    });
    const phase = (sql: string) =>
      sql.includes('UPDATE visits')
        ? 'close'
        : sql.includes('guests')
          ? 'delete'
          : sql.includes('feed_purge')
            ? 'feed'
            : sql.includes('purge_payment_data')
              ? 'payments'
              : 'keys';
    expect(calls.map((c) => phase(c.sql))).toEqual([
      'close',
      'close',
      'close',
      'delete',
      'delete',
      'keys',
      'keys',
      'feed',
      'feed',
      'feed',
      'payments',
      'payments',
    ]);
    // A busy visit is left open (visit_busy), however long it was idle.
    expect(calls[0]?.sql).toContain('NOT visit_busy(tenant_id, id)');
    expect(calls[0]?.values).toEqual([2]);
    expect(calls[3]?.values).toEqual([2, CLEANUP_DEFAULTS.sessionGraceMinutes]);
  });

  it('stops after maxBatches even if there is more to do', async () => {
    const { db, calls } = fakeDb(Array<number>(100).fill(1));
    expect(await runCleanup(db, { batchSize: 1, maxBatches: 3 })).toEqual({
      closedVisits: 3,
      deletedSessions: 3,
      expiredRequestKeys: 3,
      purgedFeedRows: 3,
      purgedPaymentData: 3,
    });
    expect(calls).toHaveLength(15);
  });

  it.each([{ batchSize: 0 }, { batchSize: 1.5 }, { maxBatches: 0 }, { sessionGraceMinutes: 0 }])(
    'rejects %o before touching the database',
    async (options) => {
      const { db, calls } = fakeDb([]);
      await expect(runCleanup(db, options)).rejects.toThrow(RangeError);
      expect(calls).toHaveLength(0);
    },
  );

  it('uses parameters only, never interpolated values', async () => {
    const { db, calls } = fakeDb([]);
    await runCleanup(db, { batchSize: 7, sessionGraceMinutes: 90 });
    for (const { sql } of calls) expect(sql).not.toMatch(/\b(7|90)\b/);
  });
});
