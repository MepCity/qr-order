import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { REPO_ROOT } from './state.mjs';

/** Resolves true when 127.0.0.1:port can be bound right now. */
export function portFree(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

/** Throws one clear error naming every taken port. */
export async function assertPortsFree(ports) {
  const taken = [];
  for (const [name, port] of Object.entries(ports))
    if (!(await portFree(port))) taken.push(name + ' ' + port);
  if (taken.length)
    throw new Error(
      'Port(s) already in use on 127.0.0.1: ' +
        taken.join(', ') +
        '. Another `pnpm stage up` may be running, or choose other ports at init.',
    );
}

/** What `pnpm build` produces and the stage runs; `up` and `init` refuse to start without it. */
export const BUILD_OUTPUTS = Object.freeze([
  'apps/api/dist/main.js',
  'apps/worker/dist/cli/payments.js',
  'apps/worker/dist/cli/cleanup.js',
  'apps/storefront/.next/BUILD_ID',
  'apps/panel/.next/BUILD_ID',
  'packages/database/dist/cli/provision.js',
  'packages/database/dist/cli/migrate.js',
  'packages/database/dist/cli/staff-create.js',
  'packages/sample-data/dist/cli/seed.js',
  'packages/payments/dist/cli/keygen.js',
  'packages/payments/dist/index.js',
]);

export function assertBuilt() {
  const missing = BUILD_OUTPUTS.filter((file) => !existsSync(join(REPO_ROOT, file)));
  if (missing.length)
    throw new Error(
      'Build outputs missing (' +
        missing.join(', ') +
        '). Run `pnpm install --frozen-lockfile && pnpm build` first; the stage never builds.',
    );
}
