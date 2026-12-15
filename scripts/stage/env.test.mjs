import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildEnvs, secretValues } from './env.mjs';
import { REPO_ROOT } from './state.mjs';
import { sampleState } from './test-support.mjs';

const load = (file) => import(pathToFileURL(join(REPO_ROOT, file)).href);
const BASE = { PATH: '/usr/bin:/bin', HOME: '/home/test' };

/** The variable names of every process; values are not part of the snapshot (they are secrets). */
const NAMES = {
  api: [
    'HOME',
    'PATH',
    'PORT',
    'QR_DEMO_DATABASE',
    'QR_HOOKS_DATABASE',
    'QR_MAIL_MODE',
    'QR_MODE',
    'QR_PANEL_ORIGIN',
    'QR_PAYMENTS_HOOK_BASE',
    'QR_PAYMENTS_PUBLIC_KEY',
    'QR_PAYMENTS_RETURN_BASE',
    'QR_STAFF_DATABASE',
    'QR_TRUST_PROXY_ADDRESSES',
    'QR_TRUST_PROXY_SECRET',
  ],
  payments: [
    'HOME',
    'PATH',
    'QR_PAYMENTS_DATABASE',
    'QR_PAYMENTS_HOOK_BASE',
    'QR_PAYMENTS_PRIVATE_KEYS',
    'QR_PAYMENTS_RETURN_BASE',
  ],
  storefront: [
    'HOME',
    'NEXT_TELEMETRY_DISABLED',
    'PATH',
    'QR_API_ORIGIN',
    'QR_CLIENT_ADDRESS_HEADER',
    'QR_PROXY_SECRET',
  ],
  panel: [
    'HOME',
    'NEXT_TELEMETRY_DISABLED',
    'PATH',
    'QR_API_ORIGIN',
    'QR_CLIENT_ADDRESS_HEADER',
    'QR_PANEL_ORIGIN',
    'QR_PROXY_SECRET',
    'QR_STOREFRONT_ORIGIN',
  ],
  'web-edge': [
    'HOME',
    'PATH',
    'QR_CLIENT_ADDRESS_HEADER',
    'QR_STAGE_EDGE',
    'QR_STAGE_EDGE_PORT',
    'QR_STAGE_EDGE_TARGET',
  ],
  'panel-edge': [
    'HOME',
    'PATH',
    'QR_CLIENT_ADDRESS_HEADER',
    'QR_STAGE_EDGE',
    'QR_STAGE_EDGE_PORT',
    'QR_STAGE_EDGE_TARGET',
  ],
  'hook-edge': [
    'HOME',
    'PATH',
    'QR_PROXY_SECRET',
    'QR_STAGE_EDGE',
    'QR_STAGE_EDGE_PORT',
    'QR_STAGE_EDGE_TARGET',
  ],
  cleanup: ['HOME', 'PATH', 'QR_WORKER_DATABASE'],
};

const names = (envs) =>
  Object.fromEntries(Object.entries(envs).map(([name, env]) => [name, Object.keys(env).sort()]));

test('env: variable names per process, nothing of the shell environment besides the base', () => {
  const envs = buildEnvs(sampleState(), BASE);
  assert.deepEqual(names(envs), NAMES);
});

test('env: no simulator variable, no insecure cookie, mail disabled, production rate limits', () => {
  const envs = buildEnvs(sampleState(), BASE);
  for (const [process, env] of Object.entries(envs)) {
    for (const name of Object.keys(env)) {
      assert.doesNotMatch(name, /SIMULATOR/, process + ' has ' + name);
      assert.notEqual(name, 'QR_STAFF_COOKIE_INSECURE', process);
      assert.notEqual(name, 'QR_RATE_LIMIT_FACTOR', process);
      assert.notEqual(name, 'QR_FEED_HEARTBEAT_MS', process);
      assert.notEqual(name, 'QR_GUEST_POLL_MS', process);
    }
  }
  assert.equal(envs.api.QR_MAIL_MODE, 'disabled');
  assert.equal(envs.api.QR_PANEL_ORIGIN, 'https://stage.example.ts.net:8443');
  assert.equal(envs.api.QR_PAYMENTS_RETURN_BASE, 'https://stage.example.ts.net');
  assert.equal(envs.api.QR_PAYMENTS_HOOK_BASE, envs.payments.QR_PAYMENTS_HOOK_BASE);
  assert.equal(envs.payments.QR_PAYMENTS_HOOK_BASE, 'https://stage.example.ts.net:10000');
  assert.equal(envs.panel.QR_STOREFRONT_ORIGIN, 'https://stage.example.ts.net');
  // Only the API holds the public key, only the payments service the private one.
  assert.equal(envs.api.QR_PAYMENTS_PRIVATE_KEYS, undefined);
});

test('env: optional rate limit factor and iyzico reporting come from init', () => {
  const envs = buildEnvs(sampleState({ 'rate-limit-factor': '5', 'iyzico-reporting': 'on' }), BASE);
  assert.equal(envs.api.QR_RATE_LIMIT_FACTOR, '5');
  assert.equal(envs.payments.QR_IYZICO_REPORTING, 'on');
});

test('env: each secret goes only to the processes that need it', () => {
  const state = sampleState();
  const envs = buildEnvs(state, BASE);
  const holders = (secret) =>
    Object.entries(envs)
      .filter(([, env]) => Object.values(env).some((value) => value.includes(secret)))
      .map(([name]) => name)
      .sort();
  assert.deepEqual(holders(state.secrets.postgres), []);
  assert.deepEqual(holders(state.secrets.roles.owner), []);
  assert.deepEqual(holders(state.paymentKeys.privateKey), ['payments']);
  assert.deepEqual(holders(state.secrets.roles.payments), ['payments']);
  assert.deepEqual(holders(state.secrets.roles.hooks), ['api']);
  assert.deepEqual(holders(state.secrets.proxy), ['api', 'hook-edge', 'panel', 'storefront']);
  assert.equal(secretValues(state).length, 10);
});

test('env: every app accepts its configuration (built config modules)', async () => {
  const envs = buildEnvs(sampleState(), BASE);
  const { loadConfig } = await load('apps/api/dist/config.js');
  const api = loadConfig(envs.api);
  assert.equal(api.staff.cookie.name, '__Host-qr-staff');
  assert.equal(api.staff.cookie.secure, true);
  assert.equal(api.staff.mail, 'disabled');
  assert.notEqual(api.hooks, null);
  assert.equal(api.rateLimits.sessionPerClient.capacity, 10);
  assert.deepEqual(api.proxy.addresses, ['127.0.0.1']);
  const { loadPaymentsConfig } = await load('apps/worker/dist/payments/config.js');
  const payments = loadPaymentsConfig(envs.payments);
  assert.equal(payments.simulatorOrigin, null);
  assert.equal(payments.hookBase, 'https://stage.example.ts.net:10000');
  const panel = await load('apps/panel/src/proxy-config.mjs');
  panel.checkPanelConfig(envs.panel);
  assert.equal(panel.isLocalMode(envs.panel), false);
  const storefront = await load('apps/storefront/src/proxy-config.mjs');
  assert.notEqual(storefront.proxyTrust(envs.storefront), null);
  const poll = await load('apps/storefront/src/poll-config.mjs');
  assert.deepEqual(poll.guestRuntime(envs.storefront), { pollMs: undefined, localMode: false });
});
