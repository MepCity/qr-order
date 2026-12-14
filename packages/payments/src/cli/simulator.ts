import { SimulatorRefused, startSimulator } from '../simulator/server.js';

// Usage: QR_MODE=local QR_SIMULATOR_PORT=<port> node packages/payments/dist/cli/simulator.js
// The payment simulator for the local lab (scripts/lab.mjs starts it on a free port). Refuses to
// start outside local mode. Logs one JSON object per line; no secret, signature or body.
// QR_SIMULATOR_CONTROL_TOKEN (optional, at least 32 characters): the control API's token; without
// it the control API takes a random token nobody learns, so it answers nobody.
const port = Number(process.env.QR_SIMULATOR_PORT ?? '0');
const controlToken = process.env.QR_SIMULATOR_CONTROL_TOKEN;
const log = (event: string, fields: Record<string, unknown> = {}) =>
  process.stdout.write(JSON.stringify({ time: new Date().toISOString(), event, ...fields }) + '\n');
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  log('simulator_config_invalid', { variables: ['QR_SIMULATOR_PORT'] });
  process.exitCode = 2;
} else {
  try {
    const simulator = await startSimulator({
      mode: process.env.QR_MODE,
      port,
      log,
      ...(controlToken ? { controlToken } : {}),
    });
    const stop = () => void simulator.close().then(() => process.exit(0));
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    log('simulator_refused', {
      reason: error instanceof SimulatorRefused ? error.message : 'start failed',
    });
    process.exitCode = 2;
  }
}
