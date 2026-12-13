import pg from 'pg';
import { provisionDatabase, provisionRoles } from '../provision.js';

// Local and test runs only (see scripts/lab.mjs). Secrets come from the environment, never argv.
const url = process.env.QR_PROVISION_DATABASE;
const owner = process.env.QR_OWNER_PASSWORD;
const runtime = process.env.QR_RUNTIME_PASSWORD;
const worker = process.env.QR_WORKER_PASSWORD;
if (!url || !URL.canParse(url) || !owner || !runtime || !worker) {
  console.error(
    'Set QR_PROVISION_DATABASE (superuser), QR_OWNER_PASSWORD, QR_RUNTIME_PASSWORD and QR_WORKER_PASSWORD.',
  );
  process.exit(2);
}
const target = new URL(url);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)) {
  console.error('Local provisioning only targets a local database.');
  process.exit(2);
}
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await provisionRoles(client, { owner, runtime, worker });
  await provisionDatabase(client, decodeURIComponent(target.pathname.slice(1)));
} finally {
  await client.end();
}
