import type { ServerResponse } from 'node:http';
import { ApiError } from '../errors.js';
import { REQUEST_ID_HEADER } from '../http.js';

const MAX_INT4 = 2_147_483_647;
const ETAG_PATTERN = /^"(0|[1-9][0-9]*)"$/;

/** Reads the correlation id assigned by requestLogger. */
export function requestIdOf(res: ServerResponse): string | undefined {
  const id = res.getHeader(REQUEST_ID_HEADER);
  return typeof id === 'string' ? id : undefined;
}

/** Strong ETag for an integer row or settings version. */
export function formatEtag(version: number): string {
  return `"${version}"`;
}

/** Attaches the strong ETag header for the returned resource version. */
export function setEtag(res: ServerResponse, version: number): void {
  res.setHeader('ETag', formatEtag(version));
}

/**
 * Parses `If-Match: "<version>"`. Missing header → 428 PRECONDITION_REQUIRED; weak ETags,
 * wildcards and non-integer values → 400 INVALID_REQUEST with field detail.
 */
export function parseIfMatch(
  header: string | undefined,
  options: { readonly allowZero?: boolean } = {},
): number {
  if (header === undefined || header.trim() === '') {
    throw new ApiError(428, 'PRECONDITION_REQUIRED');
  }
  const match = ETAG_PATTERN.exec(header.trim());
  if (!match?.[1]) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field: 'If-Match', reason: 'must be a quoted integer version' }],
    });
  }
  const version = Number(match[1]);
  const min = options.allowZero ? 0 : 1;
  if (!Number.isSafeInteger(version) || version < min || version > MAX_INT4) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [
        { field: 'If-Match', reason: `version must be an integer between ${min} and ${MAX_INT4}` },
      ],
    });
  }
  return version;
}
