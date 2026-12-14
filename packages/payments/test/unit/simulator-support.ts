import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SIMULATOR_HOOK_PROFILE, encodeEnvelope } from '../../src/index.js';
import {
  SimulatorAdapter,
  decodeEnvelope,
  type BoundProvider,
  type HookEnvelope,
} from '../../src/service.js';
import { startSimulator, type RunningSimulator } from '../../src/simulator.js';

/** A simulator, a receiver standing in for the hooks endpoint, and bound adapters. */
export interface Lab {
  sim: RunningSimulator;
  receiver: Server;
  hookUrl: string;
  received: HookEnvelope[];
  adapter: SimulatorAdapter;
  logs: string[];
  merchant(options?: { requireBuyer?: boolean }): Promise<{
    merchantId: string;
    secret: string;
    credential: Buffer;
    provider: BoundProvider;
  }>;
  control<T = Record<string, unknown>>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; data: T }>;
  close(): Promise<void>;
}

export async function lab(): Promise<Lab> {
  const logs: string[] = [];
  const sim = await startSimulator({
    mode: 'local',
    log: (event, fields) => logs.push(JSON.stringify({ event, ...fields })),
    faultHoldMs: 2_000,
    notify: { attempts: 2, retryDelayMs: 20, timeoutMs: 1_000 },
  });
  const received: HookEnvelope[] = [];
  const receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const envelope = encodeEnvelope(SIMULATOR_HOOK_PROFILE, req.headers, Buffer.concat(chunks));
      const decoded = decodeEnvelope(envelope);
      if (decoded) received.push(decoded);
      res.writeHead(200, { 'content-type': 'text/plain' }).end('OK');
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  const hookUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
  const adapter = new SimulatorAdapter({
    origin: sim.origin,
    http: { timeoutMs: 400, safeRetries: 0, breaker: { failureThreshold: 50, openMs: 1_000 } },
  });
  const control = async <T = Record<string, unknown>>(
    method: string,
    path: string,
    body?: unknown,
  ) => {
    const response = await fetch(sim.origin + path, {
      method,
      headers: { 'content-type': 'application/json', 'x-sim-control': sim.controlToken },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: (await response.json()) as T };
  };
  let accounts = 0;
  return {
    sim,
    receiver,
    hookUrl,
    received,
    adapter,
    logs,
    control,
    async merchant(options = {}) {
      const { data } = await control<{ merchantId: string; secret: string }>(
        'POST',
        '/control/merchants',
        options,
      );
      const credential = Buffer.from(JSON.stringify(data));
      const provider = adapter.bind(credential, 'account-' + accounts++);
      if (!provider) throw new Error('credential refused');
      return { merchantId: data.merchantId, secret: data.secret, credential, provider };
    },
    async close() {
      await sim.close();
      receiver.closeAllConnections();
      await new Promise((resolve) => receiver.close(resolve));
    },
  };
}

let orders = 0;
export const orderCode = () =>
  ('ORD' + Date.now().toString(36) + (orders++).toString(36))
    .toUpperCase()
    .padEnd(20, 'X')
    .slice(0, 20);

export async function waitFor<T>(fn: () => T | undefined | false, ms = 3_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
