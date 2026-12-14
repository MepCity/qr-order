import {
  CURRENCIES,
  LOCALE_PATTERN,
  SERVICE_POINT_KINDS,
  isTimeZone,
  type LocalizedText,
} from '@qr/domain';
import { z } from 'zod';
import { ApiError, type FieldIssue } from '../errors.js';

export const MAX_NAME_LENGTH = 200;
export const MAX_NAME_RAW_LENGTH = 250;
export const MAX_TIME_ZONE_LENGTH = 64;
export const MAX_LOCALES = 20;

const THEME_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const TIME_ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;
const uuidSchema = z.uuid().transform((value) => value.toLowerCase());

/** Converts Zod validation issues into structured field issues and throws 400 INVALID_REQUEST. */
export function parseAdmin<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  const fields: FieldIssue[] = [];
  for (const issue of result.error.issues) {
    const base = issue.path.map(String);
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        fields.push({ field: [...base, key].join('.'), reason: 'unknown field' });
      }
    } else {
      fields.push({
        field: base.length ? base.join('.') : 'body',
        reason: issue.message,
      });
    }
  }
  throw new ApiError(400, 'INVALID_REQUEST', { fields });
}

/** Parses a UUID path parameter or throws 400 INVALID_REQUEST naming the parameter. */
export function parseUuid(raw: string, field = 'id'): string {
  const result = uuidSchema.safeParse(raw);
  if (!result.success) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field, reason: 'must be a UUID' }],
    });
  }
  return result.data;
}

/** Turns `@qr/domain` settings issue strings (`"path: reason"`) into structured field issues. */
export function formatSettingsIssues(issues: readonly string[]): FieldIssue[] {
  return issues.map((entry) => {
    const separator = entry.indexOf(': ');
    if (separator <= 0) return { field: 'settings', reason: entry };
    return { field: entry.slice(0, separator), reason: entry.slice(separator + 2) };
  });
}

const nonBlankText = z
  .string()
  .max(MAX_NAME_RAW_LENGTH, `must be at most ${MAX_NAME_RAW_LENGTH} characters`)
  .refine((value) => !value.includes('\0'), 'must not contain NUL bytes')
  .transform((value) => value.trim())
  .pipe(
    z
      .string()
      .min(1, 'must not be blank')
      .max(MAX_NAME_LENGTH, `must be at most ${MAX_NAME_LENGTH} characters`),
  );

const localeTag = z.string().regex(LOCALE_PATTERN, 'must be a valid locale tag');

const localesSchema = z
  .array(localeTag)
  .min(1, 'must contain at least one locale')
  .max(MAX_LOCALES, `must contain at most ${MAX_LOCALES} locales`)
  .refine((list) => new Set(list).size === list.length, 'must contain distinct locales');

const timeZoneSchema = z
  .string()
  .min(1, 'must not be empty')
  .max(MAX_TIME_ZONE_LENGTH, `must be at most ${MAX_TIME_ZONE_LENGTH} characters`)
  .regex(TIME_ZONE_PATTERN, 'must match IANA time zone format')
  .refine(isTimeZone, 'must be a valid IANA time zone');

/** Localized label mirroring SQL `is_localized_text` plus per-value length and entry bounds. */
export const localizedLabelSchema: z.ZodType<LocalizedText> = z
  .record(z.string(), z.unknown())
  .superRefine((obj, ctx) => {
    const entries = Object.entries(obj);
    if (entries.length === 0) {
      ctx.issues.push({
        code: 'custom',
        path: [],
        message: 'must contain at least one locale',
        input: obj,
      });
      return;
    }
    if (entries.length > MAX_LOCALES) {
      ctx.issues.push({
        code: 'custom',
        path: [],
        message: `must contain at most ${MAX_LOCALES} locales`,
        input: obj,
      });
    }
    for (const [key, value] of entries) {
      if (!LOCALE_PATTERN.test(key)) {
        ctx.issues.push({
          code: 'custom',
          path: [key],
          message: 'must be a valid locale tag',
          input: key,
        });
      }
      if (typeof value !== 'string') {
        ctx.issues.push({
          code: 'custom',
          path: [key],
          message: 'must be a string',
          input: value,
        });
        continue;
      }
      if (value.includes('\0')) {
        ctx.issues.push({
          code: 'custom',
          path: [key],
          message: 'must not contain NUL bytes',
          input: value,
        });
        continue;
      }
      if (value.length > MAX_NAME_RAW_LENGTH || value.trim().length > MAX_NAME_LENGTH) {
        ctx.issues.push({
          code: 'custom',
          path: [key],
          message: `must be at most ${MAX_NAME_LENGTH} characters`,
          input: value,
        });
      } else if (value.trim().length === 0) {
        ctx.issues.push({
          code: 'custom',
          path: [key],
          message: 'must not be blank',
          input: value,
        });
      }
    }
  })
  .transform((obj): LocalizedText => {
    const clean: Record<string, string> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (typeof value === 'string') clean[key] = value.trim();
    }
    return clean;
  });

export const createBrandBody = z.strictObject({
  name: nonBlankText,
  theme: z.string().regex(THEME_PATTERN, 'invalid theme key').default('default'),
});

export const updateBrandBody = z
  .strictObject({
    name: nonBlankText.optional(),
    theme: z.string().regex(THEME_PATTERN, 'invalid theme key').optional(),
  })
  .refine((body) => body.name !== undefined || body.theme !== undefined, {
    message: 'at least one field is required',
  });

export const createBranchBody = z
  .strictObject({
    brandId: uuidSchema,
    name: nonBlankText,
    currency: z.enum(CURRENCIES),
    timeZone: timeZoneSchema,
    locales: localesSchema,
    defaultLocale: localeTag,
  })
  .superRefine((body, ctx) => {
    if (!body.locales.includes(body.defaultLocale)) {
      ctx.issues.push({
        code: 'custom',
        path: ['defaultLocale'],
        message: 'must be one of locales',
        input: body.defaultLocale,
      });
    }
  });

export const updateBranchBody = z
  .strictObject({
    brandId: uuidSchema.optional(),
    name: nonBlankText.optional(),
    currency: z.enum(CURRENCIES).optional(),
    timeZone: timeZoneSchema.optional(),
    locales: localesSchema.optional(),
    defaultLocale: localeTag.optional(),
  })
  .refine(
    (body) =>
      body.brandId !== undefined ||
      body.name !== undefined ||
      body.currency !== undefined ||
      body.timeZone !== undefined ||
      body.locales !== undefined ||
      body.defaultLocale !== undefined,
    { message: 'at least one field is required' },
  );

export const createAreaBody = z.strictObject({
  branchId: uuidSchema,
  name: nonBlankText,
});

export const updateAreaBody = z
  .strictObject({
    branchId: uuidSchema.optional(),
    name: nonBlankText.optional(),
  })
  .refine((body) => body.branchId !== undefined || body.name !== undefined, {
    message: 'at least one field is required',
  });

export const createPointBody = z.strictObject({
  branchId: uuidSchema,
  areaId: uuidSchema.nullable().default(null),
  kind: z.enum(SERVICE_POINT_KINDS),
  label: localizedLabelSchema,
});

export const updatePointBody = z
  .strictObject({
    branchId: uuidSchema.optional(),
    areaId: uuidSchema.nullable().optional(),
    kind: z.enum(SERVICE_POINT_KINDS).optional(),
    label: localizedLabelSchema.optional(),
  })
  .refine(
    (body) =>
      body.branchId !== undefined ||
      body.areaId !== undefined ||
      body.kind !== undefined ||
      body.label !== undefined,
    { message: 'at least one field is required' },
  );
