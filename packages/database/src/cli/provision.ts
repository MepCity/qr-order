import pg from 'pg';
import {
  closeMigrationWindow,
  openMigrationWindow,
  provisionDatabase,
  provisionRoles,
} from '../provision.js';

// Local and test runs only (see scripts/lab.mjs). Secrets come from the environment, never argv.
// `provision.js` creates the roles, hands the database over and opens the migration window;
// `provision.js --close-migration-window` closes it once the migrations ran (and refuses when a
// migration left an object of schema identity with another owner);
// `provision.js --open-migration-window` reopens it for a later release, without touching any
// role password: run it, migrate, close it again;
// `provision.js --test-staff-kdf` lowers the staff scrypt cost for test runs (never a real one).
// All of them need a superuser connection, i.e. the platform operator.
const url = process.env.QR_PROVISION_DATABASE;
const OPTIONS = ['--close-migration-window', '--open-migration-window', '--test-staff-kdf'];
const option = process.argv[2];
if (process.argv.length > 3 || (option !== undefined && !OPTIONS.includes(option))) {
  console.error('Unknown arguments. Options (one at most): ' + OPTIONS.join(', ') + '.');
  process.exit(2);
}
const closing = option !== undefined;
const owner = process.env.QR_OWNER_PASSWORD;
const runtime = process.env.QR_RUNTIME_PASSWORD;
const worker = process.env.QR_WORKER_PASSWORD;
const staff = process.env.QR_STAFF_PASSWORD;
const mailer = process.env.QR_MAILER_PASSWORD;
const payments = process.env.QR_PAYMENTS_PASSWORD;
const hooks = process.env.QR_HOOKS_PASSWORD;
if (
  !url ||
  !URL.canParse(url) ||
  (!closing && (!owner || !runtime || !worker || !staff || !mailer || !payments || !hooks))
) {
  console.error(
    'Set QR_PROVISION_DATABASE (superuser), QR_OWNER_PASSWORD, QR_RUNTIME_PASSWORD, ' +
      'QR_WORKER_PASSWORD, QR_STAFF_PASSWORD, QR_MAILER_PASSWORD, QR_PAYMENTS_PASSWORD and ' +
      'QR_HOOKS_PASSWORD.',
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
  if (option === '--close-migration-window') {
    await closeMigrationWindow(client);
  } else if (option === '--open-migration-window') {
    await openMigrationWindow(client);
  } else if (option === '--test-staff-kdf') {
    await client.query('UPDATE identity.kdf_policy SET log_n = 10, r = 8, p = 1');
  } else {
    await provisionRoles(client, {
      owner: owner ?? '',
      runtime: runtime ?? '',
      worker: worker ?? '',
      staff: staff ?? '',
      mailer: mailer ?? '',
      payments: payments ?? '',
      hooks: hooks ?? '',
    });
    await provisionDatabase(client, decodeURIComponent(target.pathname.slice(1)));
  }
} finally {
  await client.end();
}
