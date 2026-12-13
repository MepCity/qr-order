import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * QR tokens are random per seed run. scripts/lab.mjs passes the run's seed record in
 * QR_SEED_FILE; against a running `pnpm demo` the demo record is used.
 */
const seedFile = process.env.QR_SEED_FILE || resolve(__dirname, '../../../.local/seed/demo.json');
const { points } = JSON.parse(readFileSync(seedFile, 'utf8')) as {
  points: Record<string, { token: string }>;
};

export function token(alias: string): string {
  const point = points[alias];
  if (!point) throw new Error('No seeded point ' + alias + ' in ' + seedFile);
  return point.token;
}

/** The guest page of a seeded point. */
export const at = (alias: string) => '/q/' + token(alias);

/** A guest API path of a seeded point, as the browser requests it. */
export const api = (alias: string, rest: string) => '/api/v1/q/' + token(alias) + '/' + rest;

/** The browser storage slot of a seeded point (src/components/storageSlot.ts). */
export const slot = (alias: string) =>
  createHash('sha256')
    .update('qr-storage:' + token(alias))
    .digest('hex')
    .slice(0, 32);
