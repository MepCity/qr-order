import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import pg from 'pg';
import { seedSampleData } from '../seed.js';

// Usage (local only): QR_SEED_DATABASE=<qr_owner url> QR_SEED_OUTPUT=.local/seed/demo.json
const url = process.env.QR_SEED_DATABASE;
const output = process.env.QR_SEED_OUTPUT;
if (!url || !URL.canParse(url) || !output) {
  console.error('Set QR_SEED_DATABASE (qr_owner) and QR_SEED_OUTPUT.');
  process.exit(2);
}
if (new URL(url).hostname !== '127.0.0.1') {
  console.error('Sample data is only written to a local database.');
  process.exit(2);
}
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  // The local lab (test, e2e, demo) pays with the simulator: its platform switch is off by
  // default and only qr_platform (inherited by qr_owner) turns it on (decision 58). LIVE stays off.
  await client.query("SELECT ledger.set_platform_switch('payments.simulatorEnabled', true)");
  const record = await seedSampleData(client);
  const path = resolve(output);
  await mkdir(dirname(path), { recursive: true });
  // QR tokens are bearer credentials for the demo points: readable by this user only.
  await writeFile(path, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  console.log(`seed: ${Object.keys(record.points).length} points written to ${path}`);
} finally {
  await client.end();
}
