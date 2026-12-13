import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { EXIT, cleanupCommand } from '../../src/cli-main.js';

const PASSWORD = 'never-log-this-password';

async function run(env: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await cleanupCommand({
    env,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out, err, logged: [...out, ...err].map((line) => JSON.parse(line) as object) };
}

/** A port nothing listens on: bound once, then released. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const servers: Server[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const server of servers.splice(0)) {
    await new Promise((resolve) => server.close(resolve));
  }
});

describe('cleanup command', () => {
  it('exits 2 with the names of the invalid variables and nothing else', async () => {
    const result = await run({
      QR_WORKER_DATABASE: `postgresql://qr_owner:${PASSWORD}@127.0.0.1:5432/qr`,
      QR_CLEANUP_BATCH_SIZE: '0',
    });
    expect(result.code).toBe(EXIT.config);
    expect(result.out).toEqual([]);
    expect(result.logged).toEqual([
      {
        time: expect.any(String),
        event: 'cleanup_config_invalid',
        variables: ['QR_WORKER_DATABASE', 'QR_CLEANUP_BATCH_SIZE'],
      },
    ]);
    expect(result.err.join('')).not.toContain(PASSWORD);
  });

  it('exits 3 with one JSON line when the database refuses the connection', async () => {
    const port = await closedPort();
    const result = await run({
      QR_WORKER_DATABASE: `postgresql://qr_worker:${PASSWORD}@127.0.0.1:${port}/qr`,
    });
    expect(result.code).toBe(EXIT.connect);
    expect(result.logged).toEqual([
      {
        time: expect.any(String),
        event: 'cleanup_failed',
        stage: 'connect',
        error: { message: expect.stringContaining('ECONNREFUSED'), code: 'ECONNREFUSED' },
      },
    ]);
    expect(result.err.join('')).not.toContain(PASSWORD);
  });

  it('gives up after the connect timeout when the server never answers', async () => {
    // Accepts TCP connections and stays silent, like a host behind a dropping firewall.
    const silent = createServer((socket) => sockets.push(socket));
    servers.push(silent);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as { port: number };
    const started = Date.now();
    const result = await run({
      QR_WORKER_DATABASE: `postgresql://qr_worker:${PASSWORD}@127.0.0.1:${port}/qr`,
      QR_CLEANUP_CONNECT_TIMEOUT_MS: '200',
    });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result.code).toBe(EXIT.connect);
    expect(result.logged).toEqual([
      {
        time: expect.any(String),
        event: 'cleanup_failed',
        stage: 'connect',
        error: { message: expect.stringMatching(/timeout/i) },
      },
    ]);
    expect(result.err.join('')).not.toContain(PASSWORD);
  });
});
