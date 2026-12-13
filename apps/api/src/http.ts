import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { fromBodyParserError, toErrorResponse } from './error-response.js';
import { describeError, type LogSink } from './logging.js';

export const REQUEST_ID_HEADER = 'X-Request-Id';
const safeRequestId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Accepts a caller-supplied correlation id only if it cannot corrupt logs or headers. */
export function resolveRequestId(inbound: string | string[] | undefined): string {
  return typeof inbound === 'string' && safeRequestId.test(inbound) ? inbound : randomUUID();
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
        // The query string is not logged; the API does not use one.
        path: (req.url ?? '').split('?')[0],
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
