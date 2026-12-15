import { createServer, request } from 'node:http';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { clientAddressFor } from './config.mjs';
import { REPO_ROOT } from './state.mjs';

/**
 * The stage's edges: what Tailscale Funnel/serve reaches on this machine's loopback ports.
 *
 * Page edges (storefront, panel) are scripts/lab-edge.mjs with one difference: the client address
 * they write into the web server's client-address header is the last X-Forwarded-For entry when
 * the TCP peer is loopback (Funnel appends the address it accepted), otherwise the peer itself.
 * Whatever the browser sent in that header is always overwritten.
 *
 * The hook edge exposes exactly one API route, `POST /v1/hooks/payments/<account uuid>`, for the
 * payment providers' notifications; everything else is 404 and never reaches the API. It
 * forwards only content-type and the signature headers the providers' hook profiles name, caps
 * the body at 64 KB, and speaks for the client to the API like the web servers do (proxy secret
 * plus X-QR-Client-Address), so the API's per-client miss limit keeps working.
 */

// Hop-by-hop headers describe one connection and are never forwarded (RFC 9110, 7.6.1).
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const forwardable = (headers) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP_BY_HOP.has(name)));

/** The API's account ids are lower-case UUIDs (apps/api/src/hooks/hooks-http.ts). */
export const HOOK_PATH =
  /^\/v1\/hooks\/payments\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const HOOK_BODY_LIMIT = 64 * 1024;

/** Upstream answer headers the hook edge passes back to the provider. */
const HOOK_ANSWER_HEADERS = ['content-type', 'cache-control', 'retry-after'];

/**
 * The request headers the hook edge forwards: content-type and every header a provider's hook
 * profile names (packages/payments/src/providers.ts), lower-case, sorted.
 *
 * @param {readonly { hookProfile: { headers: readonly string[] } | null }[]} descriptors
 */
export function hookHeaderAllowList(descriptors) {
  const names = new Set(['content-type']);
  for (const descriptor of descriptors)
    for (const name of descriptor.hookProfile?.headers ?? []) names.add(name.toLowerCase());
  return [...names].sort();
}

/** The allow-list from the built @qr/payments (`pnpm build` first). */
export async function builtHookHeaderAllowList() {
  const entry = pathToFileURL(join(REPO_ROOT, 'packages/payments/dist/index.js')).href;
  const { PROVIDER_DESCRIPTORS } = await import(entry);
  return hookHeaderAllowList(PROVIDER_DESCRIPTORS);
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

function relay(req, res, upstream, options, onAnswer) {
  const forward = request(
    { host: upstream.hostname, port: upstream.port, method: req.method, ...options },
    (answer) => {
      // The edge already answered (an oversized body): drop the upstream answer.
      if (res.headersSent) return answer.destroy();
      onAnswer(answer);
      answer.pipe(res);
      answer.once('close', () => {
        if (!answer.complete) res.destroy();
      });
    },
  );
  forward.on('error', () => {
    if (res.destroyed || res.writableEnded) return;
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
    res.end('Bad gateway');
  });
  res.once('close', () => {
    if (!res.writableFinished) forward.destroy();
  });
  return forward;
}

/** Starts a page edge; resolves with the listening server. */
export function startPageEdge({ host = '127.0.0.1', port, target, header }) {
  const name = header.toLowerCase();
  const upstream = new URL(target);
  const server = createServer((req, res) => {
    const headers = forwardable(req.headers);
    headers[name] = clientAddressFor(req.socket.remoteAddress, req.headers['x-forwarded-for']);
    const forward = relay(req, res, upstream, { path: req.url, headers }, (answer) =>
      res.writeHead(answer.statusCode ?? 502, forwardable(answer.headers)),
    );
    req.pipe(forward);
  });
  return listen(server, port, host);
}

function answer(res, status, text) {
  if (res.writableEnded) return;
  if (res.headersSent) return res.destroy();
  res.writeHead(status, { 'content-type': 'text/plain', connection: 'close' });
  res.end(text);
}

/**
 * Starts the hook edge; resolves with the listening server.
 *
 * @param {{ host?: string, port: number, target: string, secret: string, allowList: string[], limit?: number }} options
 */
export function startHookEdge({
  host = '127.0.0.1',
  port,
  target,
  secret,
  allowList,
  limit = HOOK_BODY_LIMIT,
}) {
  const upstream = new URL(target);
  const allowed = new Set(allowList);
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || !HOOK_PATH.test(req.url ?? '')) {
      req.resume();
      return answer(res, 404, 'Not found');
    }
    const declared = req.headers['content-length'];
    if (declared !== undefined && !(Number(declared) <= limit)) {
      req.resume();
      return answer(res, 413, 'Payload too large');
    }
    const headers = {};
    for (const name of allowed)
      if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    if (declared !== undefined) headers['content-length'] = declared;
    headers['x-qr-proxy-secret'] = secret;
    headers['x-qr-client-address'] = clientAddressFor(
      req.socket.remoteAddress,
      req.headers['x-forwarded-for'],
    );
    const forward = relay(req, res, upstream, { path: req.url, headers }, (upstreamAnswer) => {
      const kept = {};
      for (const name of HOOK_ANSWER_HEADERS)
        if (upstreamAnswer.headers[name] !== undefined) kept[name] = upstreamAnswer.headers[name];
      res.writeHead(upstreamAnswer.statusCode ?? 502, kept);
    });
    let size = 0;
    let refused = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit && !refused) {
        refused = true;
        req.unpipe(forward);
        forward.destroy();
        req.resume();
        answer(res, 413, 'Payload too large');
      }
    });
    req.pipe(forward);
  });
  return listen(server, port, host);
}

/** Closes an edge server and every open connection. */
export function closeEdge(server) {
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}
