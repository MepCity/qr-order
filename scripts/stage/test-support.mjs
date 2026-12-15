import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newState } from './init.mjs';
import { REPO_ROOT } from './state.mjs';

/** Shared by the stage tests: temporary directories and a complete state with real keys. */

export const tempDir = (prefix = 'qr-stage-test-') => mkdtempSync(join(tmpdir(), prefix));

export const ORIGINS = Object.freeze({
  'web-origin': 'https://stage.example.ts.net',
  'panel-origin': 'https://stage.example.ts.net:8443',
  'hook-origin': 'https://stage.example.ts.net:10000',
});

/** A state as init writes it, with a payment key pair from the built keygen. */
export function sampleState(flags = {}) {
  const state = newState({ ...ORIGINS, ...flags });
  const lines = execFileSync(process.execPath, ['packages/payments/dist/cli/keygen.js', '1'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  }).split('\n');
  const value = (name) => lines.find((line) => line.startsWith(name + '='))?.slice(name.length + 1);
  state.paymentKeys = {
    publicKey: value('QR_PAYMENTS_PUBLIC_KEY'),
    privateKey: value('QR_PAYMENTS_PRIVATE_KEYS'),
  };
  return state;
}
