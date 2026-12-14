import type { ServerResponse } from 'node:http';
import { sha256Hex } from './hash.js';

/**
 * A read the guest polls: a strong ETag, and the payload unless the client already has it
 * (`If-None-Match`, answered 304 Not Modified).
 */
export type ConditionalResult<T> =
  | { readonly notModified: true; readonly etag: string }
  | { readonly notModified: false; readonly etag: string; readonly payload: T };

/** Checks whether an `If-None-Match` header matches the strong `etag` (RFC 9110 weak comparison). */
export function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  for (const part of header.split(',')) {
    const tag = part.trim();
    if (tag === '*' || tag === etag || tag === 'W/' + etag) return true;
  }
  return false;
}

/** A strong ETag derived from the JSON of what is answered. */
export const contentEtag = (value: unknown): string =>
  `"${sha256Hex(JSON.stringify(value)).slice(0, 32)}"`;

/** The conditional answer for `payload` under `etag` (by default its content's). */
export function conditional<T>(
  payload: T,
  ifNoneMatch: string | undefined,
  etag: string = contentEtag(payload),
): ConditionalResult<T> {
  if (matchesIfNoneMatch(ifNoneMatch, etag)) return { notModified: true, etag };
  return { notModified: false, etag, payload };
}

/** Writes a conditional answer: never cached, its ETag, then 304 or the JSON payload. */
export function sendConditional<T>(res: ServerResponse, result: ConditionalResult<T>): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('ETag', result.etag);
  if (result.notModified) {
    res.statusCode = 304;
    res.end();
    return;
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(result.payload));
}
