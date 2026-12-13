import { HttpException } from '@nestjs/common';
import { ApiError, type ErrorBody, type ErrorCode } from './errors.js';

export interface ErrorResponse {
  readonly status: number;
  readonly body: ErrorBody;
  readonly retryAfterSeconds?: number;
  /** True when the failure was not anticipated and must be logged for investigation. */
  readonly unexpected: boolean;
}

// Framework-raised exceptions (unknown route, malformed path encoding) get a generic code.
const genericCodes: Readonly<Record<number, ErrorCode>> = {
  400: 'INVALID_REQUEST',
  404: 'NOT_FOUND',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
};

/** Maps any thrown value to the uniform `{ statusCode, message, details? }` body. */
export function toErrorResponse(exception: unknown): ErrorResponse {
  if (exception instanceof ApiError) {
    const { status, code, details, retryAfterSeconds } = exception;
    return {
      status,
      body: details
        ? { statusCode: status, message: code, details }
        : { statusCode: status, message: code },
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
      unexpected: false,
    };
  }
  if (exception instanceof HttpException && exception.getStatus() < 500) {
    const status = exception.getStatus();
    return {
      status,
      body: { statusCode: status, message: genericCodes[status] ?? 'REQUEST_FAILED' },
      unexpected: false,
    };
  }
  return { status: 500, body: { statusCode: 500, message: 'INTERNAL' }, unexpected: true };
}

interface BodyParserError {
  readonly type: string;
  readonly status: number;
}

function isBodyParserError(error: unknown): error is BodyParserError {
  if (typeof error !== 'object' || error === null) return false;
  const { type, status } = error as Partial<BodyParserError>;
  return typeof type === 'string' && typeof status === 'number' && status >= 400 && status < 500;
}

/** Translates errors raised by the JSON body parser into stable API errors. */
export function fromBodyParserError(error: unknown): unknown {
  if (!isBodyParserError(error)) return error;
  if (error.status === 413) return new ApiError(413, 'PAYLOAD_TOO_LARGE');
  if (error.status === 415) return new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE');
  if (error.type === 'entity.parse.failed') return new ApiError(400, 'INVALID_JSON');
  return new ApiError(400, 'INVALID_REQUEST');
}
