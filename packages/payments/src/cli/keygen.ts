import { generateSealingKeyPair } from '../keys.js';

// Usage: node packages/payments/dist/cli/keygen.js [version]
// Prints one sealing key pair as two environment lines: QR_PAYMENTS_PUBLIC_KEY for the API and
// QR_PAYMENTS_PRIVATE_KEYS for the payments service (append to the list when rotating; see
// docs/tahsilat.md "G2a"). The private key is a secret: never commit or log it.
const raw = process.argv[2] ?? '1';
const version = Number(raw);
if (!/^[1-9][0-9]{0,8}$/.test(raw)) {
  process.stderr.write('The key version is a positive integer.\n');
  process.exitCode = 2;
} else {
  const pair = generateSealingKeyPair(version);
  process.stdout.write(`QR_PAYMENTS_PUBLIC_KEY=${pair.publicKey}\n`);
  process.stdout.write(`QR_PAYMENTS_PRIVATE_KEYS=${pair.privateKey}\n`);
}
