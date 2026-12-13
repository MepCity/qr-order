import { z } from 'zod';

export interface DatabaseConfig {
  readonly url: string;
  readonly poolMax: number;
  readonly connectionTimeoutMs: number;
  /** Upper bound for any single statement. */
  readonly statementTimeoutMs: number;
  /** Row locks in the order transaction give up instead of queueing behind a slow writer. */
  readonly lockTimeoutMs: number;
  /** The server ends a session whose transaction stalls, returning the connection slot. */
  readonly idleInTransactionTimeoutMs: number;
}

export interface AppConfig {
  readonly mode: 'local';
  readonly host: '127.0.0.1';
  readonly port: number;
  readonly bodyLimit: string;
  readonly database: DatabaseConfig;
}

const environment = z.object({
  // Only local demo and test runs exist so far. Anything else must fail at startup.
  QR_MODE: z.literal('local'),
  QR_DEMO_DATABASE: z
    .string()
    .refine((value) => URL.canParse(value) && /^postgres(ql)?:$/.test(new URL(value).protocol)),
  PORT: z.coerce.number().int().min(1).max(65535).default(3180),
});

export class ConfigError extends Error {
  constructor(readonly variables: readonly string[]) {
    // Never echo values: the database URL carries a password.
    super(`Invalid configuration: ${variables.join(', ')}. Use pnpm demo for local use.`);
    this.name = 'ConfigError';
  }
}

export function loadConfig(env: Readonly<Record<string, string | undefined>>): AppConfig {
  const result = environment.safeParse(env);
  if (!result.success) {
    throw new ConfigError([...new Set(result.error.issues.map((i) => String(i.path[0])))]);
  }
  const { QR_DEMO_DATABASE: url, PORT: port } = result.data;
  return Object.freeze({
    mode: 'local',
    host: '127.0.0.1',
    port,
    bodyLimit: '64kb',
    database: Object.freeze({
      url,
      poolMax: 10,
      connectionTimeoutMs: 4000,
      statementTimeoutMs: 5000,
      lockTimeoutMs: 2000,
      idleInTransactionTimeoutMs: 15000,
    }),
  });
}
