import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { resolve } from 'node:path';

/*
 * A storefront of its own for the browser tests that must decide what the API answers to the
 * server-rendered page (docs/sunucuda-cizim.md): the build under test, started by `next start`
 * in front of an API double. The double records every request and, unless a test answers
 * otherwise, passes it on to the lab API through the lab's web server, so the menus are the
 * seeded ones. Server-side fetches cannot be intercepted in the browser; this is where they are.
 */

export const app = resolve(__dirname, '..');
export const repo = resolve(app, '../..');

export async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

export function startNext(port: number, env: Record<string, string>): ChildProcess {
  return spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)],
    {
      cwd: app,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ...env },
    },
  );
}

export async function waitUntil(probe: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 200; i++) {
    if (await probe().catch(() => false)) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(what + ' did not start');
}

export function stopped(child: ChildProcess): Promise<number | null> {
  return new Promise((done) => {
    if (child.exitCode !== null) done(child.exitCode);
    else child.once('exit', (code) => done(code));
  });
}

/** One request as the API double received it. */
export interface Seen {
  readonly method: string;
  readonly path: string;
  readonly search: URLSearchParams;
  readonly headers: IncomingHttpHeaders;
}

/** A test's own answer: a response, or `drop` to close the connection (the API is down). */
export type Answer = { status: number; headers?: Record<string, string>; json?: unknown } | 'drop';

// The guest menu as the API sends it, loosely: tests change what they need.
export type GuestMenu = {
  locale: string;
  locales: string[];
  currency: string;
  sections: {
    id: string;
    name: string;
    items: {
      id: string;
      name: string;
      priceMinor: number;
      available: boolean;
      optionGroups: { choices: { available: boolean }[] }[];
    }[];
  }[];
};

const lab = () => {
  const origin = process.env.QR_WEB_ORIGIN;
  if (!origin) throw new Error('The storefront stack needs the lab (pnpm verify:e2e).');
  return origin;
};

const FORWARDED = ['accept', 'accept-language', 'authorization', 'content-type', 'idempotency-key'];

export interface Stack {
  /** The own storefront's origin; pages are opened at stack.origin + at(alias). */
  origin: string;
  /** Every request the API double received, in order. */
  readonly seen: Seen[];
  /** Answers instead of the lab API when it returns an answer. */
  answer: ((request: Seen) => Answer | undefined) | undefined;
  /** Changes a guest menu passed on from the lab API (both the server's and the browser's). */
  menu: ((menu: GuestMenu, request: Seen) => GuestMenu) | undefined;
  /** Holds every menu answer this long (a slow API). */
  delay: number;
  /** Rewrites the query passed on to the lab API (e.g. a language the lab has not). */
  upstream: ((request: Seen) => URLSearchParams) | undefined;
  /** Menu requests of one point the API double received. */
  menus(token: string): Seen[];
  reset(): void;
  stop(): Promise<void>;
}

async function passOn(stack: Stack, seen: Seen, body: Buffer): Promise<Answer> {
  const search = stack.upstream?.(seen) ?? seen.search;
  const query = search.size ? '?' + search.toString() : '';
  const headers: Record<string, string> = {};
  for (const name of FORWARDED) {
    const value = seen.headers[name];
    if (typeof value === 'string') headers[name] = value;
  }
  const response = await fetch(lab() + '/api' + seen.path + query, {
    method: seen.method,
    headers,
    ...(body.length ? { body: new Uint8Array(body) } : {}),
  });
  const text = await response.text();
  const json: unknown = text ? JSON.parse(text) : undefined;
  const isMenu = seen.method === 'GET' && /^\/v1\/q\/[^/]+\/menu$/.test(seen.path);
  const retryAfter = response.headers.get('retry-after');
  return {
    status: response.status,
    ...(retryAfter ? { headers: { 'retry-after': retryAfter } } : {}),
    json: isMenu && response.ok && stack.menu ? stack.menu(json as GuestMenu, seen) : json,
  };
}

export async function startStack(): Promise<Stack> {
  const running: { api?: Server; next?: ChildProcess } = {};
  const stack: Stack = {
    origin: '',
    seen: [],
    answer: undefined,
    menu: undefined,
    upstream: undefined,
    delay: 0,
    menus: (token) =>
      stack.seen.filter((s) => s.method === 'GET' && s.path === '/v1/q/' + token + '/menu'),
    reset() {
      stack.seen.length = 0;
      stack.answer = stack.menu = stack.upstream = undefined;
      stack.delay = 0;
    },
    async stop() {
      const { api, next } = running;
      if (next && next.exitCode === null) {
        next.kill('SIGTERM');
        await stopped(next);
      }
      await new Promise((done) => (api ? api.close(done) : done(undefined)));
    },
  };
  const api = (running.api = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://api.double');
    const seen: Seen = {
      method: req.method ?? 'GET',
      path: url.pathname,
      search: url.searchParams,
      headers: req.headers,
    };
    stack.seen.push(seen);
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      void (async () => {
        if (stack.delay && /\/menu$/.test(seen.path))
          await new Promise((done) => setTimeout(done, stack.delay));
        const answer = stack.answer?.(seen) ?? (await passOn(stack, seen, Buffer.concat(chunks)));
        if (answer === 'drop') {
          req.socket.destroy();
          return;
        }
        res.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers });
        res.end(answer.json === undefined ? '' : JSON.stringify(answer.json));
      })().catch(() => req.socket.destroy());
    });
  }));
  await new Promise<void>((done) => api.listen(0, '127.0.0.1', done));
  const apiPort = (api.address() as { port: number }).port;
  const port = await freePort();
  const next = (running.next = startNext(port, {
    QR_API_ORIGIN: 'http://127.0.0.1:' + apiPort,
    QR_PROXY_SECRET: '',
    QR_CLIENT_ADDRESS_HEADER: '',
  }));
  // Nothing reads its output; drained so a full pipe never blocks it.
  next.stdout?.resume();
  next.stderr?.resume();
  stack.origin = 'http://127.0.0.1:' + port;
  await waitUntil(async () => (await fetch(stack.origin + '/')).ok, 'own storefront');
  return stack;
}
