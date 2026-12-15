import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ProviderRegistry,
  SimulatorAdapter,
  parsePrivateKeys,
  type ProviderAdapter,
} from '@qr/payments/service';
import { randomUUID } from 'node:crypto';
import { parsePublicKey, seal } from '@qr/payments';
import { CONTROL_HEADER, startSimulator, type RunningSimulator } from '@qr/payments/simulator';
import pg from 'pg';
import type { CrashPoint } from '../../src/payments/context.js';
import { PaymentsService } from '../../src/payments/service.js';
import {
  guest,
  guestCall,
  newKeys,
  prepaidRound,
  scratch,
  tenant,
  type Guest,
  type Keys,
  type Merchant,
  type Scratch,
  type Tenant,
} from './payments-support.js';

/**
 * The whole path in one place: a scratch database, the real simulator (in process), the built
 * API (apps/api/dist/main.js, its own process, notification endpoint as qr_hooks) and payments
 * services in process, every log line kept for the log scans.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

export interface Stack {
  readonly db: Scratch;
  readonly su: pg.Client;
  readonly owner: pg.Client;
  readonly staff: pg.Client;
  readonly runtime: pg.Client;
  readonly pool: pg.Pool;
  readonly sim: RunningSimulator;
  readonly keys: Keys;
  readonly a: Tenant;
  readonly b: Tenant;
  readonly apiOrigin: string;
  /** Every log line: API stdout and stderr, simulator, services. */
  readonly logs: string[];
  /** Provider calls the services made: `METHOD path`. */
  readonly calls: string[];
  service(options?: ServiceOptions): PaymentsService;
  /**
   * A prepaid round and its payment; `buyer`: the buyer data the guest gave, sealed here as the
   * guest API will (for the tenant and the payment's request key).
   */
  pay(t: Tenant, quantity?: number, buyer?: Record<string, string>): Promise<Paid>;
  /** A simulator merchant; `requireBuyer`: it requires the buyer's name and e-mail. */
  merchant(options?: { requireBuyer?: boolean }): Promise<Merchant>;
  /** A call to the simulator's control API (its per-run token). */
  control(path: string, body?: unknown, method?: string): Promise<Response>;
  close(): Promise<void>;
}

export interface ServiceOptions {
  readonly crash?: (point: CrashPoint, id: string) => void | Promise<void>;
  readonly now?: () => Date;
  readonly invalidEventsThreshold?: number;
  readonly timeoutMs?: number;
  readonly leaseSeconds?: number;
  readonly concurrency?: number;
  readonly batchSize?: number;
  readonly monotonic?: () => number;
  /** The simulator adapter can look refunds up (decision 60; default true). */
  readonly refundLookup?: boolean;
  readonly maxRounds?: number;
  /** The simulator's origin as the adapter calls it (a closed port: nothing is ever sent). */
  readonly origin?: string;
  /** Registers this instead of the simulator adapter (a test double around it). */
  readonly wrap?: (simulator: SimulatorAdapter) => ProviderAdapter;
}

export interface Paid {
  readonly guest: Guest;
  readonly round: string;
  readonly payment: string;
}

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  await new Promise((done) => server.close(done));
  if (typeof address !== 'object' || address === null) throw new Error('no port');
  return address.port;
}

async function connect(url: string) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}

/** Starts the built API on a free port; resolves once /readyz answers. */
export async function startApi(env: Record<string, string>, logs: string[]) {
  const port = await freePort();
  const child = spawn(process.execPath, [resolve(root, 'apps/api/dist/main.js')], {
    env: { ...env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const keep = (chunk: Buffer) => logs.push(...chunk.toString('utf8').split('\n').filter(Boolean));
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  const origin = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error('the API exited with ' + child.exitCode);
    const ready = await fetch(origin + '/readyz').then(
      (r) => r.ok,
      () => false,
    );
    if (ready) return { origin, child };
    await new Promise((done) => setTimeout(done, 100));
  }
  child.kill('SIGKILL');
  throw new Error('the API did not start');
}

export const stopChild = (child: ChildProcess) =>
  new Promise<void>((done) => {
    if (child.exitCode !== null) return done();
    child.once('exit', () => done());
    child.kill('SIGTERM');
  });

export function apiEnv(db: Scratch, keys: Keys): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    QR_MODE: 'local',
    QR_DEMO_DATABASE: db.url('runtime'),
    QR_STAFF_DATABASE: db.url('staff'),
    QR_PANEL_ORIGIN: 'http://127.0.0.1:9',
    QR_STAFF_COOKIE_INSECURE: '1',
    QR_HOOKS_DATABASE: db.url('hooks'),
    QR_PAYMENTS_PUBLIC_KEY: keys.publicKey,
    QR_PAYMENTS_RETURN_BASE: 'http://127.0.0.1:9',
    QR_RATE_LIMIT_FACTOR: '20',
  };
}

export async function stack(): Promise<Stack> {
  const db = await scratch();
  const [su, owner, staff, runtime] = await Promise.all([
    connect(db.url('superuser')),
    connect(db.url('owner')),
    connect(db.url('staff')),
    connect(db.url('runtime')),
  ]);
  await owner.query("SELECT ledger.set_platform_switch('payments.simulatorEnabled', true)");
  const logs: string[] = [];
  const calls: string[] = [];
  const sim = await startSimulator({
    mode: 'local',
    log: (event, fields) => logs.push(JSON.stringify({ source: 'simulator', event, ...fields })),
    notify: { attempts: 3, retryDelayMs: 100, timeoutMs: 2_000 },
    faultHoldMs: 5_000,
  });
  const control = (path: string, body?: unknown, method = 'POST') =>
    fetch(sim.origin + path, {
      method,
      headers: { 'content-type': 'application/json', [CONTROL_HEADER]: sim.controlToken },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const merchant = async (options: { requireBuyer?: boolean } = {}) => {
    const response = await control('/control/merchants', options);
    if (!response.ok) throw new Error('merchant refused: ' + response.status);
    return (await response.json()) as Merchant;
  };
  const keys = newKeys(1);
  const a = await tenant({ owner, staff }, 'pa', await merchant(), keys);
  const b = await tenant({ owner, staff }, 'pb', await merchant(), keys);
  const api = await startApi(apiEnv(db, keys), logs);
  const pool = new pg.Pool({ connectionString: db.url('payments'), max: 12 });
  pool.on('error', () => undefined);
  const counting: typeof fetch = (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    calls.push(`${init?.method ?? 'GET'} ${url.pathname}`);
    return fetch(input, init);
  };
  const service = (options: ServiceOptions = {}) => {
    const wrap = options.wrap ?? ((simulator: SimulatorAdapter) => simulator);
    const registry = new ProviderRegistry([
      wrap(
        new SimulatorAdapter({
          origin: options.origin ?? sim.origin,
          refundLookup: options.refundLookup ?? true,
          http: {
            timeoutMs: options.timeoutMs ?? 1_500,
            safeRetries: 1,
            retryDelayMs: 20,
            breaker: { failureThreshold: 4, openMs: 300 },
            fetch: counting,
          },
        }),
      ),
    ]);
    return new PaymentsService({
      db: pool,
      registry,
      keys: parsePrivateKeys(keys.privateKey),
      log: (level, event, fields = {}) =>
        logs.push(JSON.stringify({ source: 'service', level, event, ...fields })),
      returnBase: 'http://127.0.0.1:9',
      hookBase: api.origin,
      batchSize: options.batchSize ?? 20,
      leaseSeconds: options.leaseSeconds ?? 10,
      concurrency: options.concurrency ?? 4,
      invalidEventsThreshold: options.invalidEventsThreshold ?? 20,
      ...(options.crash ? { crash: options.crash } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.monotonic ? { monotonic: options.monotonic } : {}),
      ...(options.maxRounds ? { maxRounds: options.maxRounds } : {}),
    });
  };
  const pay = async (t: Tenant, quantity = 1, buyer?: Record<string, string>): Promise<Paid> => {
    const g = await guest(owner, t);
    const round = await prepaidRound(runtime, g, quantity);
    const requestKey = randomUUID();
    const publicKey = parsePublicKey(keys.publicKey);
    const sealed = buyer
      ? seal(publicKey, Buffer.from(JSON.stringify(buyer)), {
          purpose: 'buyer',
          tenantId: t.id,
          requestKey,
        })
      : null;
    const started = await guestCall<{ id: string }>(
      runtime,
      g,
      "ledger.guest_start_payment($1, $2, 'ROUND', $3, NULL, $4, $5)",
      [g.hash, requestKey, round, sealed, sealed ? publicKey.version : null],
    );
    if (!started) throw new Error('no payment');
    return { guest: g, round, payment: started.id };
  };
  return {
    db,
    su,
    owner,
    staff,
    runtime,
    pool,
    sim,
    keys,
    a,
    b,
    apiOrigin: api.origin,
    logs,
    calls,
    service,
    pay,
    merchant,
    control,
    close: async () => {
      await stopChild(api.child);
      await sim.close();
      await pool.end();
      for (const client of [runtime, staff, owner, su]) await client.end().catch(() => undefined);
      await db.drop();
    },
  };
}
