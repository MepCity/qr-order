import {
  OPERATION_LIMITS,
  PAYMENT_ACCOUNT_MODES,
  PAYMENT_PROVIDERS,
  SETTLEMENT_METHODS,
  type PaymentAccountMode,
  type PaymentProvider,
} from '@qr/domain';
import { BUYER_FIELDS, isBuyerField, type BuyerField } from '@qr/payments';
import { z } from 'zod';
import { ApiError, type FieldIssue } from '../errors.js';
import { CSV_LOCALES } from './day-report-csv.js';
import { businessDaySchema } from './ledger-pages.js';

const SIMULATOR_MERCHANT_PATTERN = /^sim_[A-Za-z0-9]{16}$/;
const SIMULATOR_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_AMOUNT_MINOR = Number.MAX_SAFE_INTEGER;

const noNul = (value: string) => !value.includes('\0');

const trimmedText = (max: number, maxRaw: number) =>
  z
    .string()
    .max(maxRaw, `must be at most ${maxRaw} characters`)
    .refine(noNul, 'must not contain NUL bytes')
    .transform((value) => value.trim())
    .pipe(z.string().min(1, 'must not be blank').max(max, `must be at most ${max} characters`));

const reasonText = trimmedText(
  OPERATION_LIMITS.reasonMaxLength,
  OPERATION_LIMITS.reasonMaxLength * 4,
);

const optionalReference = trimmedText(
  OPERATION_LIMITS.referenceMaxLength,
  OPERATION_LIMITS.referenceMaxLength * 4,
)
  .nullable()
  .optional()
  .default(null);

/** `day` omitted: the branch's business day now. */
export const dayReportQuery = z.strictObject({
  day: businessDaySchema.optional(),
  locale: z.enum(CSV_LOCALES).default('tr'),
});

export const requestRefundBody = z.strictObject({
  amountMinor: z.int().min(1).max(MAX_AMOUNT_MINOR),
  reason: reasonText,
});

export const manualRefundBody = z.strictObject({
  method: z.enum(SETTLEMENT_METHODS),
  amountMinor: z.int().min(1).max(MAX_AMOUNT_MINOR),
  reason: reasonText,
  reference: optionalReference,
});

export const resolveRefundBody = z.strictObject({
  outcome: z.enum(['SUCCEEDED', 'FAILED']),
  reason: reasonText,
});

export interface SimulatorCredentialInput {
  readonly merchantId: string;
  readonly secret: string;
  readonly buyerFields?: readonly BuyerField[];
}

export type PaymentAccountInput =
  | {
      readonly provider: 'SIMULATOR';
      readonly mode: 'TEST';
      readonly credential: SimulatorCredentialInput;
    }
  | {
      readonly provider: Exclude<PaymentProvider, 'SIMULATOR'>;
      readonly mode: PaymentAccountMode;
      readonly credential: Readonly<Record<string, unknown>>;
    };

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Validates `PUT /v1/admin/payment-account` with static error reasons only: no field value or
 * credential key is ever reflected in any validation error.
 */
export function parsePaymentAccountBody(raw: unknown): PaymentAccountInput {
  if (!isPlainObject(raw)) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field: 'body', reason: 'must be an object' }],
    });
  }
  const fields: FieldIssue[] = [];
  for (const key of Object.keys(raw)) {
    if (key !== 'provider' && key !== 'mode' && key !== 'credential') {
      fields.push({ field: 'body', reason: 'unknown field' });
      break;
    }
  }
  const provider = raw.provider;
  const mode = raw.mode;
  const credential = raw.credential;
  if (
    typeof provider !== 'string' ||
    !(PAYMENT_PROVIDERS as readonly string[]).includes(provider)
  ) {
    fields.push({ field: 'provider', reason: 'must be a known payment provider' });
  }
  if (typeof mode !== 'string' || !(PAYMENT_ACCOUNT_MODES as readonly string[]).includes(mode)) {
    fields.push({ field: 'mode', reason: 'must be TEST or LIVE' });
  }
  if (!isPlainObject(credential)) {
    fields.push({ field: 'credential', reason: 'must be an object' });
  }
  if (fields.length > 0) throw new ApiError(400, 'INVALID_REQUEST', { fields });

  const validProvider = provider as PaymentProvider;
  const validMode = mode as PaymentAccountMode;
  const validCred = credential as Record<string, unknown>;

  if (validProvider !== 'SIMULATOR') {
    return { provider: validProvider, mode: validMode, credential: validCred };
  }
  if (validMode !== 'TEST') {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field: 'mode', reason: 'simulator accounts must use TEST mode' }],
    });
  }
  for (const key of Object.keys(validCred)) {
    if (key !== 'merchantId' && key !== 'secret' && key !== 'buyerFields') {
      fields.push({ field: 'credential', reason: 'unknown credential field' });
      break;
    }
  }
  const { merchantId, secret, buyerFields } = validCred;
  if (typeof merchantId !== 'string' || !SIMULATOR_MERCHANT_PATTERN.test(merchantId)) {
    fields.push({ field: 'credential.merchantId', reason: 'invalid format' });
  }
  if (typeof secret !== 'string' || !SIMULATOR_SECRET_PATTERN.test(secret)) {
    fields.push({ field: 'credential.secret', reason: 'invalid format' });
  }
  let parsedBuyerFields: BuyerField[] | undefined;
  if (buyerFields !== undefined) {
    if (!Array.isArray(buyerFields) || buyerFields.length > BUYER_FIELDS.length) {
      fields.push({ field: 'credential.buyerFields', reason: 'invalid buyer fields list' });
    } else {
      const seen: BuyerField[] = [];
      for (const entry of buyerFields) {
        if (!isBuyerField(entry) || seen.includes(entry)) {
          fields.push({ field: 'credential.buyerFields', reason: 'invalid buyer fields list' });
          break;
        }
        seen.push(entry);
      }
      parsedBuyerFields = seen;
    }
  }
  if (fields.length > 0) throw new ApiError(400, 'INVALID_REQUEST', { fields });

  return {
    provider: 'SIMULATOR',
    mode: 'TEST',
    credential: {
      merchantId: merchantId as string,
      secret: secret as string,
      ...(parsedBuyerFields && parsedBuyerFields.length > 0
        ? { buyerFields: parsedBuyerFields }
        : {}),
    },
  };
}

/**
 * Returns true when an `Accept` header explicitly asks for `text/csv` with positive quality at
 * least as high as `application/json`. Wildcards (`*\/*`) and omitted headers default to JSON.
 */
export function wantsCsv(accept: string | undefined): boolean {
  if (!accept) return false;
  let csvQ = -1;
  let jsonQ = -1;
  for (const part of accept.split(',').slice(0, 20)) {
    const [rawType, ...params] = part.trim().split(';');
    const type = rawType?.trim().toLowerCase();
    if (type !== 'text/csv' && type !== 'application/json') continue;
    let q = 1;
    for (const param of params) {
      const match = /^\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)\s*$/i.exec(param);
      if (match?.[1] !== undefined) q = Number(match[1]);
    }
    if (type === 'text/csv') csvQ = Math.max(csvQ, q);
    else jsonQ = Math.max(jsonQ, q);
  }
  return csvQ > 0 && csvQ >= jsonQ;
}
