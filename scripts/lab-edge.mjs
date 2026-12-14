import { createServer, request } from 'node:http';
import { pathToFileURL } from 'node:url';

/**
 * The lab's stand-in for the edge in front of the web server (a load balancer in production,
 * docs/kararlar.md 09). It forwards every request to `target` and overwrites `header` with the
 * address of the connection it accepted, so whatever a browser sent in that header is gone. The
 * web server's proxy reads the client address from this header only (QR_CLIENT_ADDRESS_HEADER).
 * Like a real load balancer it passes disconnects on in both directions: a browser that leaves
 * (closing a tab, navigating away from a live stream) cancels the request upstream, and an
 * upstream that breaks off mid-answer cuts the browser's response, so no stream outlives its
 * client. Local use only: plain HTTP, no upgrades.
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

/** `::ffff:1.2.3.4` is an IPv4 client on a dual-stack socket. */
const clientOf = (socket) => (socket.remoteAddress ?? '').replace(/^::ffff:(?=\d+\.)/i, '');

/** Starts the edge; resolves with the listening server. */
export function startEdge({ host = '127.0.0.1', port, target, header }) {
  const name = header.toLowerCase();
  const upstream = new URL(target);
  const server = createServer((req, res) => {
    const headers = forwardable(req.headers);
    headers[name] = clientOf(req.socket);
    const forward = request(
      {
        host: upstream.hostname,
        port: upstream.port,
        method: req.method,
        path: req.url,
        headers,
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, forwardable(answer.headers));
        answer.pipe(res);
        // Upstream broke off before the end of its answer: the browser must see the break too.
        answer.once('close', () => {
          if (!answer.complete) res.destroy();
        });
      },
    );
    forward.on('error', () => {
      if (res.destroyed) return;
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('Bad gateway');
    });
    // The browser left before the answer ended: cancel the upstream request (and its stream).
    res.once('close', () => {
      if (!res.writableFinished) forward.destroy();
    });
    req.pipe(forward);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

// `node scripts/lab-edge.mjs <port> <target> <header>`: used by the browser tests, which run in
// their own process.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [port, target, header] = process.argv.slice(2);
  const server = await startEdge({ port: Number(port), target, header });
  console.log('edge listening on ' + server.address().port);
  process.on('SIGTERM', () => {
    server.closeAllConnections();
    server.close(() => process.exit(0));
  });
}
