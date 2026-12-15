import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { after, before, test } from 'node:test';
import {
  HOOK_BODY_LIMIT,
  builtHookHeaderAllowList,
  closeEdge,
  hookHeaderAllowList,
  startHookEdge,
  startPageEdge,
} from './edges.mjs';

/** An upstream that records each request and answers with its headers and body size. */
async function echoServer() {
  const seen = [];
  const server = createServer((req, res) => {
    let size = 0;
    req.on('data', (chunk) => (size += chunk.length));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, size });
      res.writeHead(200, { 'content-type': 'application/json', 'x-upstream-only': '1' });
      res.end(JSON.stringify({ headers: req.headers, size }));
    });
    req.on('error', () => {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, seen, origin: 'http://127.0.0.1:' + server.address().port };
}

/**
 * A raw request (fetch would refuse some headers and chunk control). An edge that refuses a body
 * answers and closes without reading the rest, so writing may then fail with EPIPE/ECONNRESET:
 * the answer, if it arrived, counts.
 */
function send(port, { method = 'GET', path = '/', headers = {}, body, chunks }) {
  return new Promise((resolve, reject) => {
    let answered = false;
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      answered = true;
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      res.on('error', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', (error) => {
      if (answered) return;
      if (error.code === 'EPIPE' || error.code === 'ECONNRESET')
        setTimeout(() => (answered ? undefined : resolve({ status: error.code })), 300);
      else reject(error);
    });
    if (chunks) {
      const next = (i) => {
        if (i === chunks.length) return req.end();
        if (!req.write(chunks[i])) req.once('drain', () => next(i + 1));
        else setImmediate(() => next(i + 1));
      };
      next(0);
    } else req.end(body);
  });
}

const UUID = '0b6f9e2a-3c4d-4e5f-8a9b-0c1d2e3f4a5b';
const HEADER = 'x-stage-client-address';
let upstream, page, hook;

before(async () => {
  upstream = await echoServer();
  page = await startPageEdge({ port: 0, target: upstream.origin, header: HEADER });
  hook = await startHookEdge({
    port: 0,
    target: upstream.origin,
    secret: 's'.repeat(40),
    allowList: hookHeaderAllowList([
      { hookProfile: { headers: ['x-iyz-signature-v3'] } },
      { hookProfile: null },
    ]),
  });
});

after(async () => {
  await closeEdge(page);
  await closeEdge(hook);
  await closeEdge(upstream.server);
});

test('page edge: a loopback peer (Funnel) names the client in X-Forwarded-For', async () => {
  const res = await send(page.address().port, {
    headers: { 'x-forwarded-for': '198.51.100.4, 203.0.113.7' },
  });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.text).headers[HEADER], '203.0.113.7');
});

test('page edge: a forged client-address header is always overwritten', async () => {
  const withXff = await send(page.address().port, {
    headers: { [HEADER]: '192.0.2.99', 'x-forwarded-for': '203.0.113.8' },
  });
  assert.equal(JSON.parse(withXff.text).headers[HEADER], '203.0.113.8');
  const without = await send(page.address().port, { headers: { [HEADER]: '192.0.2.99' } });
  assert.equal(JSON.parse(without.text).headers[HEADER], '127.0.0.1');
});

test('hook edge: the allow-list is content-type plus the providers’ signature headers', async () => {
  assert.deepEqual(
    hookHeaderAllowList([
      { hookProfile: { headers: ['X-Sim-Signature'] } },
      { hookProfile: { headers: ['x-iyz-signature-v3'] } },
      { hookProfile: null },
    ]),
    ['content-type', 'x-iyz-signature-v3', 'x-sim-signature'],
  );
  // The built package's hook profiles (packages/payments/src/providers.ts) decide the list.
  const built = await builtHookHeaderAllowList();
  assert.ok(built.includes('content-type'));
  assert.ok(built.includes('x-iyz-signature-v3'));
  assert.deepEqual(built, [...built].sort());
});

test('hook edge: forwards POST /v1/hooks/payments/<uuid> with allowed headers only', async () => {
  const before = upstream.seen.length;
  const res = await send(hook.address().port, {
    method: 'POST',
    path: '/v1/hooks/payments/' + UUID,
    headers: {
      'content-type': 'application/json',
      'x-iyz-signature-v3': 'sig',
      cookie: 'a=b',
      authorization: 'Bearer x',
      'x-qr-proxy-secret': 'forged',
      'x-qr-client-address': '192.0.2.1',
      'x-forwarded-for': '203.0.113.20',
    },
    body: '{"ok":true}',
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers['x-upstream-only'], undefined);
  assert.equal(upstream.seen.length, before + 1);
  const { headers, size } = upstream.seen.at(-1);
  assert.equal(size, 11);
  assert.equal(headers['x-iyz-signature-v3'], 'sig');
  assert.equal(headers.cookie, undefined);
  assert.equal(headers.authorization, undefined);
  assert.equal(headers['x-forwarded-for'], undefined);
  assert.equal(headers['x-qr-proxy-secret'], 's'.repeat(40));
  assert.equal(headers['x-qr-client-address'], '203.0.113.20');
});

test('hook edge: other methods and paths are 404 and never reach the API', async () => {
  const before = upstream.seen.length;
  const port = hook.address().port;
  const refused = [
    { method: 'GET', path: '/v1/hooks/payments/' + UUID },
    { method: 'PUT', path: '/v1/hooks/payments/' + UUID },
    { method: 'POST', path: '/v1/admin/auth/login' },
    { method: 'POST', path: '/v1/hooks/payments/' + UUID + '?x=1' },
    { method: 'POST', path: '/v1/hooks/payments/' + UUID.toUpperCase() },
    { method: 'POST', path: '/v1/hooks/payments/../admin/' + UUID },
    { method: 'GET', path: '/readyz' },
    { method: 'POST', path: '/' },
  ];
  for (const request of refused) {
    const res = await send(port, { ...request, body: '{}' });
    assert.equal(res.status, 404, request.method + ' ' + request.path);
  }
  assert.equal(upstream.seen.length, before);
});

test('hook edge: bodies over 64 KB are refused (declared or streamed)', async () => {
  const port = hook.address().port;
  const path = '/v1/hooks/payments/' + UUID;
  const before = upstream.seen.length;
  const declared = await send(port, {
    method: 'POST',
    path,
    // Headers only: the declared length alone is refused before any body byte.
    headers: { 'content-type': 'application/json', 'content-length': String(HOOK_BODY_LIMIT + 1) },
  });
  assert.equal(declared.status, 413);
  assert.equal(upstream.seen.length, before);
  const streamed = await send(port, {
    method: 'POST',
    path,
    headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
    chunks: Array.from({ length: 5 }, () => Buffer.alloc(16 * 1024 + 1, 98)),
  });
  assert.ok([413, 'EPIPE', 'ECONNRESET'].includes(streamed.status), String(streamed.status));
  assert.equal(upstream.seen.length, before);
  const exact = await send(port, {
    method: 'POST',
    path,
    headers: { 'content-type': 'application/json' },
    body: Buffer.alloc(HOOK_BODY_LIMIT, 99),
  });
  assert.equal(exact.status, 200);
  assert.equal(upstream.seen.at(-1).size, HOOK_BODY_LIMIT);
});
