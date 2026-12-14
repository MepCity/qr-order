/**
 * @qr/payments/simulator: the payment simulator's server and its protocol, for the local lab
 * and the tests. The server refuses to start outside local mode.
 */
export {
  SimulatorRefused,
  startSimulator,
  type RunningSimulator,
  type SimulatorOptions,
} from './simulator/server.js';
export {
  CONTROL_HEADER,
  SIMULATOR_BUYER_FIELDS,
  SIMULATOR_SCENARIOS,
  isScenario,
  parseSimulatorCredential,
  type SimulatorCredential,
  type SimulatorFault,
  type SimulatorScenario,
} from './simulator/protocol.js';
export type { SentNotification, SimulatorLog } from './simulator/notifier.js';
