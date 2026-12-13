import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { fromBodyParserError, toErrorResponse } from './error-response.js';
import { sha256Hex } from './hash.js';
import { describeError, type LogSink } from './logging.js';

export const REQUEST_ID_HEADER = 'X-Request-Id';
const safeRequestId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Accepts a caller-supplied correlation id only if it cannot corrupt logs or headers. */
export function resolveRequestId(inbound: string | string[] | undefined): string {
  return typeof inbound === 'string' && safeRequestId.test(inbound) ? inbound : randomUUID();
}

/**
 * The path as logged. A QR token is a bearer credential for its point, so it is replaced by a
 * short hash: still correlatable across log lines, useless for ordering. The query string is
 * dropped; only `?locale=` exists.
 */
export function loggedPath(url: string | undefined): string {
  const path = (url ?? '').split('?')[0] ?? '';
  return path.replace(
    /^\/v1\/q\/([^/]+)/,
    (_, token: string) => '/v1/q/~' + sha256Hex(token).slice(0, 12),
  );
}

function requestIdOf(res: ServerResponse): string | undefined {
  const id = res.getHeader(REQUEST_ID_HEADER);
  return typeof id === 'string' ? id : undefined;
}

type Next = (error?: unknown) => void;

/** Assigns the correlation id and writes one structured line when the response ends. */
export function requestLogger(log: LogSink) {
  return (req: IncomingMessage, res: ServerResponse, next: Next): void => {
    const started = process.hrtime.bigint();
    const requestId = resolveRequestId(req.headers['x-request-id']);
    res.setHeader(REQUEST_ID_HEADER, requestId);
    let written = false;
    const write = () => {
      if (written) return;
      written = true;
      log({
        level: 'info',
        event: 'http_request',
        requestId,
        method: req.method,
        path: loggedPath(req.url),
        status: res.statusCode,
        aborted: !res.writableFinished,
        durationMs: Number((process.hrtime.bigint() - started) / 1000n) / 1000,
      });
    };
    res.once('finish', write);
    res.once('close', write);
    next();
  };
}

/** Express error middleware: must keep four parameters to be recognised as one. */
export function bodyParserErrors(
  error: unknown,
  _req: IncomingMessage,
  _res: ServerResponse,
  next: Next,
): void {
  next(fromBodyParserError(error));
}

@Catch()
export class UniformErrorFilter implements ExceptionFilter {
  constructor(private readonly log: LogSink) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<ServerResponse>();
    const { status, body, retryAfterSeconds, unexpected } = toErrorResponse(exception);
    if (unexpected) {
      this.log({
        level: 'error',
        event: 'unhandled_error',
        requestId: requestIdOf(res),
        error: describeError(exception),
      });
    }
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (retryAfterSeconds !== undefined) res.setHeader('Retry-After', String(retryAfterSeconds));
    res.end(JSON.stringify(body));
  }
}
