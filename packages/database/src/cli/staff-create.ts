import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { WeakPasswordError, createFirstOwner } from '../staff-accounts.js';

// Usage: QR_STAFF_CREATE_DATABASE=<qr_owner url> pnpm staff:create --tenant <uuid> \
//          --email <address> --name <display name>
// The password is read from the terminal without echo (asked twice), or as the first line of
// standard input when that is not a terminal. Never from argv or the environment: both are
// visible to other processes and end up in shell history.
function usage(message: string): never {
  console.error(message);
  console.error(
    'Usage: QR_STAFF_CREATE_DATABASE=<qr_owner url> pnpm staff:create --tenant <uuid> --email <address> --name <display name>',
  );
  process.exit(2);
}

function readHidden(prompt: string): Promise<string> {
  const input = process.stdin;
  return new Promise((resolve, reject) => {
    let value = '';
    process.stderr.write(prompt);
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    const done = (result: string | Error) => {
      input.setRawMode(false);
      input.pause();
      input.removeListener('data', onData);
      process.stderr.write('\n');
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return done(value);
        if (char === '\u0003') return done(new Error('Cancelled'));
        if (char === '\u007f' || char === '\b') value = [...value].slice(0, -1).join('');
        else value += char;
      }
    };
    input.on('data', onData);
  });
}

async function readFirstLine(): Promise<string> {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    lines.close();
    return line;
  }
  return '';
}

async function readPassword(): Promise<string> {
  if (!process.stdin.isTTY) return readFirstLine();
  const first = await readHidden('Password: ');
  const second = await readHidden('Repeat: ');
  if (first !== second) usage('The passwords differ.');
  return first;
}

const { values } = parseArgs({
  options: {
    tenant: { type: 'string' },
    email: { type: 'string' },
    name: { type: 'string' },
  },
  strict: true,
  allowPositionals: false,
});
const url = process.env.QR_STAFF_CREATE_DATABASE;
if (!url || !URL.canParse(url)) usage('Set QR_STAFF_CREATE_DATABASE to the qr_owner connection.');
const { tenant, email, name } = values;
if (!tenant || !/^[0-9a-f-]{36}$/i.test(tenant)) usage('--tenant must be the tenant id.');
if (!email || !/^[^@\s]+@[^@\s]+$/.test(email.trim())) usage('--email must be an address.');
if (!name || !name.trim()) usage('--name must not be empty.');

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  // identity.create_first_owner is granted to qr_owner only (through qr_platform); checking first gives a
  // clear message.
  const { rows } = await client.query<{ role: string }>('SELECT current_user AS role');
  if (rows[0]?.role !== 'qr_owner') usage('staff:create must run as qr_owner.');
  const password = await readPassword();
  const id = await createFirstOwner(client, {
    tenantId: tenant,
    email: email.trim().toLowerCase(),
    displayName: name.trim(),
    password,
  });
  console.log('staff: owner ' + id + ' created for tenant ' + tenant);
} catch (error) {
  if (error instanceof WeakPasswordError) usage(error.message);
  // SQLSTATE and message only: never the error object, which could echo statement parameters.
  const code = (error as { code?: unknown }).code;
  if ((error as { constraint?: unknown }).constraint === 'staff_users_email_exists')
    console.error(
      'This address already has an account; its password is left as it is. Adding it to ' +
        'another tenant is an invitation (K4).',
    );
  console.error(
    error instanceof Error ? error.message : 'staff:create failed',
    typeof code === 'string' ? '(' + code + ')' : '',
  );
  process.exitCode = 1;
} finally {
  await client.end();
}
