import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import {
  closeMigrationWindow,
  createFirstOwner,
  migrate,
  openMigrationWindow,
  provisionDatabase,
  writeTenant,
} from '@qr/database';
import { generateSealingKeyPair } from '@qr/payments';
import { Client } from 'pg';
import { afterAll, beforeAll, expect } from 'vitest';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import type { LogEntry } from '../../src/logging.js';
import { e2eVenue, freePort, waitHealth, type VenueOptions } from './payments-e2e-venue.js';

const execFileAsync = promisify(execFile);
const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const paymentsCli = resolve(rootDir, 'apps/worker/dist/cli/payments.js');
// Same advisory lock key as the database & worker tests so migration windows never overlap.
const WINDOW_LOCK = 72_301_446_118;
const PANEL_ORIGIN = 'https://panel.example';
const RETURN_BASE = 'http://127.0.0.1:3000';

const envUrls = {
  superuser: process.env.QR_TEST_SUPERUSER ?? '',
  owner: process.env.QR_TEST_OWNER ?? '',
  runtime: process.env.QR_DEMO_DATABASE ?? '',
  staff: process.env.QR_STAFF_DATABASE ?? '',
  hooks: process.env.QR_TEST_HOOKS_DATABASE ?? '',
  payments: process.env.QR_TEST_PAYMENTS_DATABASE ?? '',
};
if (
  process.env.QR_MODE !== 'local' ||
  Object.values(envUrls).some((url) => !url || new URL(url).hostname !== '127.0.0.1')
) {
  throw new Error('Use pnpm verify');
}

const atDb = (url: string, dbName: string) => {
  const parsed = new URL(url);
  parsed.pathname = '/' + dbName;
  return parsed.href;
};

/**
 * The end-to-end stack of the payments tests: a dedicated scratch PostgreSQL database, the real
 * NestJS API, the real simulator process and the real payments service run with `--once`.
 * Registers its own beforeAll/afterAll in the calling describe. Never imports the service or
 * simulator subpaths of @qr/payments (boundary.test.ts).
 */
export function useE2eStack() {
  const dbName = 'qr_api_pay_' + randomBytes(6).toString('hex');
  const keys = generateSealingKeyPair(1);
  const simControlToken = randomBytes(24).toString('hex');
  const apiLogs: LogEntry[] = [];
  const serviceLogs: string[] = [];

  let app: INestApplication;
  let apiOrigin = '';
  let simProc: ChildProcess;
  let simOrigin = '';
  let ownerDb: Client;
  let suDb: Client;

  async function runPaymentsOnce(extraEnv: Record<string, string> = {}) {
    const { stdout, stderr } = await execFileAsync(process.execPath, [paymentsCli, '--once'], {
      env: {
        ...process.env,
        QR_MODE: 'local',
        QR_PAYMENTS_DATABASE: atDb(envUrls.payments, dbName),
        QR_PAYMENTS_PRIVATE_KEYS: keys.privateKey,
        QR_PAYMENTS_RETURN_BASE: RETURN_BASE,
        QR_PAYMENTS_HOOK_BASE: apiOrigin,
        QR_SIMULATOR_ORIGIN: simOrigin,
        ...extraEnv,
      },
      timeout: 20_000,
    });
    serviceLogs.push(stdout, stderr);
  }

  async function simControl(method: string, path: string, body?: unknown) {
    const res = await fetch(`${simOrigin}${path}`, {
      method,
      headers: {
        'X-Sim-Control': simControlToken,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
    if (!res.ok) throw new Error(`simulator ${method} ${path}: ${res.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  }

  async function adminReq(
    method: string,
    path: string,
    cookie: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const res = await fetch(`${apiOrigin}/v1/admin/${path}`, {
      method,
      headers: {
        Origin: PANEL_ORIGIN,
        'X-QR-Panel': '1',
        Cookie: '__Host-qr-staff=' + cookie,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
    const isJson = res.headers.get('content-type')?.includes('application/json') ?? false;
    return {
      status: res.status,
      headers: res.headers,
      text,
      data: text && isJson ? JSON.parse(text) : undefined,
    };
  }

  async function guestReq(
    qrToken: string,
    method: string,
    path: string,
    guestToken?: string,
    body?: unknown,
    key: string = randomUUID(),
  ) {
    const res = await fetch(`${apiOrigin}/v1/q/${qrToken}/${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
        ...(guestToken ? { Authorization: 'Bearer ' + guestToken } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
    return {
      status: res.status,
      headers: res.headers,
      text,
      data: text ? JSON.parse(text) : undefined,
    };
  }

  function refFromRedirect(payment: { redirect: { url?: string } | null }): string {
    const url = payment.redirect?.url ?? '';
    const ref = url.split('/').at(-1) ?? '';
    if (!ref) throw new Error('missing simulator session ref in redirect: ' + url);
    return ref;
  }

  async function makeVenue(opts: VenueOptions = {}) {
    const written = await writeTenant(ownerDb, e2eVenue(opts));
    const email = `owner-${randomUUID().slice(0, 8)}@example.com`;
    const password = 'Owner-' + randomUUID();
    await createFirstOwner(ownerDb, {
      tenantId: written.tenantId,
      email,
      displayName: 'Venue Owner',
      password,
    });
    const login = await fetch(`${apiOrigin}/v1/admin/auth/login`, {
      method: 'POST',
      headers: {
        Origin: PANEL_ORIGIN,
        'X-QR-Panel': '1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password }),
    });
    expect(login.status).toBe(200);
    const cookie =
      /^__Host-qr-staff=([^;]*)/.exec(login.headers.get('set-cookie') ?? '')?.[1] ?? '';

    const merchant = (await simControl('POST', '/control/merchants', {
      requireBuyer: opts.requireBuyer ?? false,
    })) as { merchantId: string; secret: string; buyerFields?: string[] };

    const putAcct = await adminReq('PUT', 'payment-account', cookie, {
      provider: 'SIMULATOR',
      mode: 'TEST',
      credential: merchant,
    });
    expect(putAcct.status).toBe(200);
    const firstPoint = Object.values(written.points)[0]!;
    return {
      tenantId: written.tenantId,
      branchId: firstPoint.branchId,
      points: written.points,
      cookie,
      merchant,
      account: putAcct.data,
    };
  }

  async function placeOrder(
    qrToken: string,
    guestToken: string,
    payment: 'PAY_LATER' | 'ONLINE',
    productId: 'latte' | 'cake' = 'latte',
  ) {
    const menu = (await guestReq(qrToken, 'GET', 'menu')).data;
    const price = productId === 'latte' ? 10000 : 15000;
    const res = await guestReq(qrToken, 'POST', 'orders', guestToken, {
      payment,
      policyVersion: menu.settings.version,
      currency: menu.currency,
      items: [{ productId, expectedUnitMinor: price, quantity: 1 }],
    });
    expect(res.status).toBe(201);
    return res.data as { id: string; state: string; totalMinor: number };
  }

  beforeAll(async () => {
    const admin = new Client({ connectionString: atDb(envUrls.superuser, 'qr_demo') });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE ${dbName}`);
    } finally {
      await admin.end();
    }
    suDb = new Client({ connectionString: atDb(envUrls.superuser, dbName) });
    await suDb.connect();
    await provisionDatabase(suDb, dbName);

    const lock = new Client({ connectionString: atDb(envUrls.superuser, 'qr_demo') });
    await lock.connect();
    try {
      await lock.query('SELECT pg_advisory_lock($1)', [WINDOW_LOCK]);
      await openMigrationWindow(lock);
      try {
        await migrate({ connectionString: atDb(envUrls.owner, dbName) });
      } finally {
        await closeMigrationWindow(lock);
      }
    } finally {
      await lock.end();
    }
    await suDb.query('UPDATE identity.kdf_policy SET log_n = 10, r = 8, p = 1');

    ownerDb = new Client({ connectionString: atDb(envUrls.owner, dbName) });
    await ownerDb.connect();
    await ownerDb.query("SELECT ledger.set_platform_switch('payments.simulatorEnabled', true)");

    const simPort = await freePort();
    simOrigin = `http://127.0.0.1:${simPort}`;
    simProc = spawn('pnpm', ['--filter', '@qr/payments', 'simulator'], {
      cwd: rootDir,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        ...process.env,
        QR_MODE: 'local',
        QR_SIMULATOR_PORT: String(simPort),
        QR_SIMULATOR_CONTROL_TOKEN: simControlToken,
      },
    });
    await waitHealth(`${simOrigin}/healthz`);

    const appConfig = loadConfig({
      QR_MODE: 'local',
      QR_DEMO_DATABASE: atDb(envUrls.runtime, dbName),
      QR_STAFF_DATABASE: atDb(envUrls.staff, dbName),
      QR_HOOKS_DATABASE: atDb(envUrls.hooks, dbName),
      QR_PAYMENTS_PUBLIC_KEY: keys.publicKey,
      QR_PAYMENTS_RETURN_BASE: RETURN_BASE,
      QR_PANEL_ORIGIN: PANEL_ORIGIN,
      QR_RATE_LIMIT_FACTOR: '1000',
    });
    app = await createApp(appConfig, { log: (entry) => apiLogs.push(entry) });
    app.useLogger(false);
    await app.listen(0, '127.0.0.1');
    apiOrigin = await app.getUrl();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    simProc?.kill('SIGTERM');
    await ownerDb?.end();
    await suDb?.end();
    const admin = new Client({ connectionString: atDb(envUrls.superuser, 'qr_demo') });
    await admin.connect();
    await admin.query(`DROP DATABASE ${dbName} WITH (FORCE)`).finally(() => admin.end());
  }, 30_000);

  return {
    get apiOrigin() {
      return apiOrigin;
    },
    get simOrigin() {
      return simOrigin;
    },
    get ownerDb() {
      return ownerDb;
    },
    get suDb() {
      return suDb;
    },
    /** The scratch database as the payments service's role sees it. */
    paymentsUrl: () => atDb(envUrls.payments, dbName),
    apiLogs,
    serviceLogs,
    runPaymentsOnce,
    simControl,
    adminReq,
    guestReq,
    refFromRedirect,
    makeVenue,
    placeOrder,
  };
}

export type E2eStack = ReturnType<typeof useE2eStack>;
