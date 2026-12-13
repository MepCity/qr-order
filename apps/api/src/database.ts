import { NotFoundException } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import type { PaymentPolicyInput } from '@qr/domain';

export interface Point extends PaymentPolicyInput {
  tenant_id: string;
  id: string;
  label: string;
  venue: string;
  brand: string;
  currency: string;
}
export class Database {
  private readonly pool: Pool;
  constructor(url: string) {
    this.pool = new Pool({
      connectionString: url,
      max: 10,
      connectionTimeoutMillis: 4000,
      statement_timeout: 5000,
    });
  }
  async onModuleDestroy() {
    await this.pool.end();
  }
  async atPoint<T>(code: string, fn: (db: PoolClient, p: Point) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    let discard = false;
    try {
      await db.query('BEGIN');
      // Transaction-scoped configuration cannot follow this client back into the pool.
      const scope = await db.query(
        "SELECT set_config('qr.tenant', tenant_for_code($1)::text, true) AS tenant",
        [code],
      );
      if (!scope.rows[0]?.tenant) throw new NotFoundException('UNKNOWN_POINT');
      const { rows } = await db.query<Point>(
        `SELECT p.*,v.name as venue,v.brand,v.currency FROM points p
     JOIN venues v ON v.id=p.tenant_id WHERE p.code=$1 FOR SHARE OF p`,
        [code],
      );
      if (!rows[0]) throw new NotFoundException('UNKNOWN_POINT');
      const result = await fn(db, rows[0]);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await db.query('ROLLBACK');
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      db.release(discard);
    }
  }
}
