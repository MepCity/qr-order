import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { isIP, type AddressInfo, type Socket } from 'node:net';
import { constantTimeEqual, verifyHmacHex } from '../digest.js';
import { SimulatorEngine } from './engine.js';
import { HttpError, jsonBody, readBody, sendHtml, sendJson } from './http-util.js';
import { Notifier, isLoopbackUrl, type SimulatorLog } from './notifier.js';
import { abandonedPage, messagePage, paymentPage } from './page.js';
import {
  CONTROL_HEADER,
  MERCHANT_HEADER,
  SIMULATOR_BUYER_FIELDS,
  REQUEST_SKEW_MS,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  isScenario,
  requestSigningString,
  type SimulatorFault,
} from './protocol.js';
import { SimulatorState, type Merchant } from './state.js';

/**
 * The simulator's server (node:http): the provider API the adapter calls (/api, signed per
 * merchant), the hosted payment page (/pay), and the control API tests and the lab use
 * (/control: merchants, outcomes, faults, slowness, the clock, sent notifications). It binds
 * 127.0.0.1 only and refuses to start outside local mode, the same rule as the API's local-only
 * settings. The control API answers only loopback peers that send the run's own token
 * (X-Sim-Control; RunningSimulator.controlToken, or QR_SIMULATOR_CONTROL_TOKEN for the CLI), so
 * another local page or process cannot mint merchants or settle payments. State is in memory.
 * Logs carry references and outcomes, never a secret, signature, buyer field or body.
 */

export interface SimulatorOptions {
  /** QR_MODE of the process; anything but `local` refuses to start. */
  readonly mode: string | undefined;
  readonly port?: number;
  /** The origin guests reach the page at; defaults to http://127.0.0.1:<port>. */
  readonly publicOrigin?: string;
  readonly log?: SimulatorLog;
  /** How long a TIMEOUT fault holds a request before dropping it. */
  readonly faultHoldMs?: number;
  readonly notify?: { attempts?: number; retryDelayMs?: number; timeoutMs?: number };
  /** The control API's token (at least 32 characters); a random one when not given. */
  readonly controlToken?: string;
}

export interface RunningSimulator {
  readonly origin: string;
  /** What the control API requires in X-Sim-Control. */
  readonly controlToken: string;
  readonly state: SimulatorState;
  readonly engine: SimulatorEngine;
  readonly notifier: Notifier;
  close(): Promise<void>;
}

export class SimulatorRefused extends Error {}

const silent: SimulatorLog = () => undefined;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

function isLoopbackPeer(address: string | undefined): boolean {
  if (!address) return false;
  const plain = address.startsWith('::ffff:') ? address.slice(7) : address;
  return (isIP(plain) === 4 && plain.startsWith('127.')) || plain === '::1';
}

/** A control request: from a loopback peer, with the run's token. */
function controlAllowed(req: IncomingMessage, token: string): boolean {
  const given = req.headers[CONTROL_HEADER];
  return (
    isLoopbackPeer(req.socket.remoteAddress) &&
    typeof given === 'string' &&
    constantTimeEqual(Buffer.from(given, 'utf8'), Buffer.from(token, 'utf8'))
  );
}

function authenticate(state: SimulatorState, req: IncomingMessage, body: string): Merchant {
  const id = req.headers[MERCHANT_HEADER];
  const timestamp = req.headers[TIMESTAMP_HEADER];
  const signature = req.headers[SIGNATURE_HEADER];
  const merchant = typeof id === 'string' ? state.merchants.get(id) : undefined;
  if (
    !merchant ||
    typeof timestamp !== 'string' ||
    typeof signature !== 'string' ||
    Math.abs(Date.now() - Number(timestamp)) > REQUEST_SKEW_MS ||
    !verifyHmacHex(
      merchant.secret,
      requestSigningString(req.method ?? '', req.url ?? '', timestamp, body),
      signature,
    )
  )
    throw new HttpError(401, 'UNAUTHENTICATED');
  return merchant;
}

export async function startSimulator(options: SimulatorOptions): Promise<RunningSimulator> {
  if (options.mode !== 'local') throw new SimulatorRefused('the simulator runs in local mode only');
  if (options.controlToken !== undefined && options.controlToken.length < 32)
    throw new SimulatorRefused('the control token has at least 32 characters');
  const controlToken = options.controlToken ?? randomBytes(32).toString('base64url');
  const log = options.log ?? silent;
  const state = new SimulatorState();
  const notifier = new Notifier(
    {
      attempts: options.notify?.attempts ?? 4,
      retryDelayMs: options.notify?.retryDelayMs ?? 250,
      timeoutMs: options.notify?.timeoutMs ?? 5_000,
    },
    log,
    () => state.now(),
  );
  const sockets = new Set<Socket>();
  const held = new Set<ServerResponse>();
  // Set once the port (and so the page's origin) is known; requests before that get 503.
  const ready: { engine?: SimulatorEngine } = {};

  const holdFor = (res: ServerResponse, fault: SimulatorFault) => {
    if (fault === 'ERROR') {
      sendJson(res, 503, { error: 'UNAVAILABLE' });
      return;
    }
    held.add(res);
    setTimeout(() => {
      held.delete(res);
      res.destroy();
    }, options.faultHoldMs ?? 30_000).unref();
  };

  const api = async (
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    e: SimulatorEngine,
  ) => {
    const body = await readBody(req);
    const merchant = authenticate(state, req, body);
    if (merchant.fault) return holdFor(res, merchant.fault);
    const listing = path === '/api/transactions';
    const delay = listing ? merchant.listDelayMs : merchant.delayMs;
    if (delay > 0) await sleep(delay);
    const method = req.method ?? '';
    let match: RegExpExecArray | null;
    if (method === 'POST' && path === '/api/sessions') {
      const { session, created } = e.start(merchant, jsonBody(body));
      return sendJson(res, created ? 201 : 200, {
        reference: session.reference,
        redirectUrl: e.redirectUrl(session),
      });
    }
    if (method === 'GET' && (match = /^\/api\/payments\/([A-Za-z0-9]+)$/.exec(path)))
      return sendJson(res, 200, e.payment(merchant, match[1] ?? ''));
    if (method === 'POST' && (match = /^\/api\/payments\/([A-Za-z0-9]+)\/cancel$/.exec(path))) {
      const result = e.cancel(merchant, match[1] ?? '');
      return sendJson(res, result.status, result.body);
    }
    if (method === 'POST' && path === '/api/refunds') {
      const result = e.refund(merchant, jsonBody(body));
      return sendJson(res, result.status, result.body);
    }
    if (method === 'GET' && (match = /^\/api\/refunds\/([A-Za-z0-9-]+)$/.exec(path)))
      return sendJson(res, 200, e.refundStatus(merchant, match[1] ?? ''));
    if (method === 'GET' && path === '/api/transactions') {
      const query = new URL(req.url ?? '', 'http://x').searchParams;
      const from = Date.parse(query.get('from') ?? '');
      const to = Date.parse(query.get('to') ?? '');
      if (Number.isNaN(from) || Number.isNaN(to)) throw new HttpError(400, 'WINDOW');
      return sendJson(res, 200, e.transactions(merchant, from, to));
    }
    throw new HttpError(404, 'NOT_FOUND');
  };

  const page = async (
    req: IncomingMessage,
    res: ServerResponse,
    reference: string,
    e: SimulatorEngine,
  ) => {
    const session = state.sessions.get(reference);
    if (!session) return sendHtml(res, 404, messagePage('Ödeme bulunamadı.', 'Payment not found.'));
    if (req.method === 'GET') {
      const expired = state.settle(session).state === 'EXPIRED';
      return sendHtml(res, 200, paymentPage(session, expired));
    }
    const scenario = new URLSearchParams(await readBody(req, 4096)).get('scenario');
    if (!isScenario(scenario)) throw new HttpError(400, 'SCENARIO');
    const { returnUrl } = e.complete(reference, scenario);
    if (returnUrl === null) return sendHtml(res, 200, abandonedPage());
    res.writeHead(303, { location: returnUrl, 'cache-control': 'no-store' });
    res.end();
  };

  const control = async (
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    e: SimulatorEngine,
  ) => {
    const method = req.method ?? '';
    const input = method === 'GET' ? {} : jsonBody(await readBody(req));
    let match: RegExpExecArray | null;
    if (method === 'POST' && path === '/control/merchants') {
      const requireBuyer = input.requireBuyer === true;
      const merchant = state.createMerchant(requireBuyer);
      return sendJson(res, 201, {
        merchantId: merchant.id,
        secret: merchant.secret,
        ...(requireBuyer ? { buyerFields: SIMULATOR_BUYER_FIELDS } : {}),
      });
    }
    if (
      method === 'PUT' &&
      (match = /^\/control\/merchants\/([A-Za-z0-9_]+)\/behaviour$/.exec(path))
    ) {
      const merchant = state.merchants.get(match[1] ?? '');
      if (!merchant) throw new HttpError(404, 'NOT_FOUND');
      const ms = (value: unknown) =>
        typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 120_000
          ? value
          : null;
      const delayMs = ms(input.delayMs ?? 0);
      const listDelayMs = ms(input.listDelayMs ?? 0);
      if (delayMs === null || listDelayMs === null) throw new HttpError(400, 'BEHAVIOUR');
      merchant.delayMs = delayMs;
      merchant.listDelayMs = listDelayMs;
      return sendJson(res, 200, { merchantId: merchant.id, delayMs, listDelayMs });
    }
    if (method === 'PUT' && (match = /^\/control\/merchants\/([A-Za-z0-9_]+)\/fault$/.exec(path))) {
      const merchant = state.merchants.get(match[1] ?? '');
      if (!merchant) throw new HttpError(404, 'NOT_FOUND');
      const fault = input.fault;
      if (fault !== null && fault !== 'TIMEOUT' && fault !== 'ERROR')
        throw new HttpError(400, 'FAULT');
      merchant.fault = fault;
      return sendJson(res, 200, { merchantId: merchant.id, fault });
    }
    if (
      method === 'POST' &&
      (match = /^\/control\/sessions\/([A-Za-z0-9_-]+)\/complete$/.exec(path))
    ) {
      if (!isScenario(input.scenario)) throw new HttpError(400, 'SCENARIO');
      const delay = typeof input.delayMs === 'number' ? input.delayMs : undefined;
      const { session } = e.complete(match[1] ?? '', input.scenario, delay);
      return sendJson(res, 200, { reference: session.reference, state: session.state });
    }
    if (method === 'GET' && (match = /^\/control\/sessions\/([A-Za-z0-9_-]+)$/.exec(path))) {
      const session = state.sessions.get(match[1] ?? '');
      if (!session) throw new HttpError(404, 'NOT_FOUND');
      state.settle(session);
      const { returnUrl: _r, notifyUrl: _n, ...visible } = session;
      return sendJson(res, 200, visible);
    }
    if (method === 'POST' && path === '/control/clock') {
      const advance = input.advanceMs;
      if (typeof advance !== 'number' || !Number.isFinite(advance) || advance < 0)
        throw new HttpError(400, 'CLOCK');
      return sendJson(res, 200, { now: new Date(state.advance(advance)).toISOString() });
    }
    if (method === 'GET' && path === '/control/notifications')
      return sendJson(res, 200, { items: notifier.sent });
    throw new HttpError(404, 'NOT_FOUND');
  };

  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0] ?? '';
    const e = ready.engine;
    const route = async () => {
      if (!e) throw new HttpError(503, 'STARTING');
      if (path.startsWith('/api/')) return api(req, res, path, e);
      if (path.startsWith('/control/')) {
        if (!controlAllowed(req, controlToken)) throw new HttpError(403, 'FORBIDDEN');
        return control(req, res, path, e);
      }
      const pay = /^\/pay\/([A-Za-z0-9_-]+)$/.exec(path);
      if (pay && (req.method === 'GET' || req.method === 'POST'))
        return page(req, res, pay[1] ?? '', e);
      if (req.method === 'GET' && path === '/healthz') return sendJson(res, 200, { ok: true });
      throw new HttpError(404, 'NOT_FOUND');
    };
    route().catch((error: unknown) => {
      if (res.headersSent) return void res.destroy();
      if (error instanceof HttpError) return sendJson(res, error.status, { error: error.code });
      log('simulator_error', { name: error instanceof Error ? error.name : 'unknown' });
      sendJson(res, 500, { error: 'INTERNAL' });
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const origin = options.publicOrigin ?? `http://127.0.0.1:${port}`;
  if (!isLoopbackUrl(origin) || new URL(origin).origin !== origin) {
    server.close();
    throw new SimulatorRefused('the simulator is reached on a loopback origin only');
  }
  const engine = new SimulatorEngine(state, notifier, log, origin);
  ready.engine = engine;
  log('simulator_started', { origin });
  return {
    origin,
    controlToken,
    state,
    engine,
    notifier,
    close: async () => {
      notifier.close();
      for (const res of held) res.destroy();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
