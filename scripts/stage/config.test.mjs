import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_PORTS, clientAddressFor, parsePorts, validateOrigins } from './config.mjs';

const good = {
  web: 'https://h.example.ts.net',
  panel: 'https://h.example.ts.net:8443',
  hook: 'https://h.example.ts.net:10000',
};

test('origins: three distinct bare https origins are accepted', () => {
  assert.deepEqual(validateOrigins(good), good);
});

test('origins: http, paths, trailing slash, credentials, missing and duplicates are refused', () => {
  const refused = [
    [{ ...good, web: 'http://h.example.ts.net' }, /--web-origin must be an https origin/],
    [{ ...good, panel: 'https://h.example.ts.net:8443/' }, /--panel-origin must be a bare origin/],
    [{ ...good, hook: 'https://h.example.ts.net:10000/v1' }, /--hook-origin must be a bare/],
    [{ ...good, web: 'https://u:p@h.example.ts.net' }, /--web-origin must be a bare origin/],
    [{ ...good, web: 'https://h.example.ts.net?x=1' }, /--web-origin must be a bare origin/],
    [{ ...good, hook: undefined }, /--hook-origin is required/],
    [{ ...good, panel: good.web }, /must differ/],
    [{ ...good, web: 'not a url' }, /--web-origin must be an https origin/],
  ];
  for (const [origins, message] of refused) assert.throws(() => validateOrigins(origins), message);
});

test('ports: defaults, overrides, range and distinctness', () => {
  assert.deepEqual({ ...parsePorts({}) }, DEFAULT_PORTS);
  assert.equal(parsePorts({ 'api-port': '5180' }).api, 5180);
  assert.throws(() => parsePorts({ 'api-port': '80' }), /--api-port/);
  assert.throws(() => parsePorts({ 'hook-port': 'x' }), /--hook-port/);
  assert.throws(() => parsePorts({ 'web-port': '4180' }), /every port must differ/);
});

test('client address: last X-Forwarded-For entry only from a loopback peer', () => {
  // Tailscale Funnel/serve on this machine connects from loopback and appends the real client.
  assert.equal(clientAddressFor('127.0.0.1', '203.0.113.7'), '203.0.113.7');
  assert.equal(clientAddressFor('::ffff:127.0.0.1', '198.51.100.1, 203.0.113.7'), '203.0.113.7');
  assert.equal(clientAddressFor('::1', '2001:db8::1'), '2001:db8::1');
  assert.equal(clientAddressFor('127.0.0.1', ['10.0.0.1', '203.0.113.9']), '203.0.113.9');
  // No header, or a last entry that is not an address: the peer.
  assert.equal(clientAddressFor('127.0.0.1', undefined), '127.0.0.1');
  assert.equal(clientAddressFor('127.0.0.1', '203.0.113.7, garbage'), '127.0.0.1');
  // A peer that is not loopback: its forged X-Forwarded-For is ignored.
  assert.equal(clientAddressFor('192.0.2.5', '203.0.113.7'), '192.0.2.5');
  assert.equal(clientAddressFor('::ffff:192.0.2.5', '127.0.0.1'), '192.0.2.5');
});
