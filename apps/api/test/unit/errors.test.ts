import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { fromBodyParserError, toErrorResponse } from '../../src/error-response.js';
import { ApiError } from '../../src/errors.js';
import { mapGuestOpError } from '../../src/guest-operations.js';

describe('toErrorResponse', () => {
  it('keeps the code in message and adds details only when present', () => {
    expect(toErrorResponse(new ApiError(409, 'POLICY_CHANGED')).body).toEqual({
      statusCode: 409,
      message: 'POLICY_CHANGED',
    });
    const details = {
      items: [
        { index: 0, productId: 'latte', reason: 'PRICE_CHANGED' as const, currentUnitMinor: 1 },
      ],
    };
    expect(toErrorResponse(new ApiError(409, 'PRICE_CHANGED', details)).body).toEqual({
      statusCode: 409,
      message: 'PRICE_CHANGED',
      details,
    });
  });

  it('passes the retry hint through', () => {
    expect(toErrorResponse(new ApiError(409, 'IN_PROGRESS', undefined, 1))).toMatchObject({
      status: 409,
      retryAfterSeconds: 1,
      unexpected: false,
    });
  });

  it('gives framework exceptions a generic code instead of their text', () => {
    expect(toErrorResponse(new NotFoundException('Cannot GET /secret')).body).toEqual({
      statusCode: 404,
      message: 'NOT_FOUND',
    });
    expect(toErrorResponse(new BadRequestException('Unexpected token')).body).toEqual({
      statusCode: 400,
      message: 'INVALID_REQUEST',
    });
  });

  it.each([
    new Error('relation "rounds" violates constraint at 10.0.0.5'),
    Object.assign(new Error('duplicate key'), { code: '23505' }),
    'a thrown string',
    undefined,
  ])('reports unknown failures as 500 INTERNAL without leaking them (%#)', (thrown) => {
    const response = toErrorResponse(thrown);
    expect(response).toEqual({
      status: 500,
      body: { statusCode: 500, message: 'INTERNAL' },
      unexpected: true,
    });
  });
});

describe('fromBodyParserError', () => {
  const parserError = (type: string, status: number) =>
    Object.assign(new Error(type), { type, status, statusCode: status });

  it('maps parser failures to stable codes', () => {
    expect(fromBodyParserError(parserError('entity.parse.failed', 400))).toMatchObject({
      status: 400,
      code: 'INVALID_JSON',
    });
    expect(fromBodyParserError(parserError('entity.too.large', 413))).toMatchObject({
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
    });
    expect(fromBodyParserError(parserError('charset.unsupported', 415))).toMatchObject({
      status: 415,
      code: 'UNSUPPORTED_MEDIA_TYPE',
    });
    expect(fromBodyParserError(parserError('request.aborted', 400))).toMatchObject({
      status: 400,
      code: 'INVALID_REQUEST',
    });
  });

  it('leaves unrelated errors untouched', () => {
    const error = new Error('boom');
    expect(fromBodyParserError(error)).toBe(error);
    const serverSide = Object.assign(new Error('x'), { type: 'x', status: 500 });
    expect(fromBodyParserError(serverSide)).toBe(serverSide);
  });
});

describe('mapGuestOpError', () => {
  it('answers a withdrawal refused by an online payment in progress with 409 PAYMENT_IN_PROGRESS', () => {
    const mapped = mapGuestOpError({ code: '23514', constraint: 'rounds_payment_in_progress' });
    expect(mapped).toBeInstanceOf(ApiError);
    expect(toErrorResponse(mapped).body).toEqual({
      statusCode: 409,
      message: 'PAYMENT_IN_PROGRESS',
    });
  });
});
