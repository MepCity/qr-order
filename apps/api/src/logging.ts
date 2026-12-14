export type LogLevel = 'info' | 'error';

export interface LogEntry {
  readonly level: LogLevel;
  readonly event: string;
  readonly [field: string]: unknown;
}

export type LogSink = (entry: LogEntry) => void;

/** One JSON object per line on stdout. */
export const stdoutLog: LogSink = (entry) => {
  process.stdout.write(JSON.stringify({ time: new Date().toISOString(), ...entry }) + '\n');
};

/**
 * Safety net for logged error text: a library error that quotes the request path (a framework's
 * "Cannot GET /v1/q/…") must not carry a QR token into the logs, whatever its spelling.
 */
export function redactPaths(text: string): string {
  return text
    .replace(/\/+v1\/+q\/+[^/\s?#'"]+/gi, '/v1/q/:token')
    .replace(/\/+v1\/+pay\/+[^/\s?#'"]+/gi, '/v1/pay/:returnCode');
}

export function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { value: redactPaths(String(error)) };
  const code = (error as { code?: unknown }).code;
  return {
    name: error.name,
    message: redactPaths(error.message),
    ...(typeof code === 'string' ? { code } : {}),
    ...(error.stack === undefined ? {} : { stack: redactPaths(error.stack) }),
  };
}
