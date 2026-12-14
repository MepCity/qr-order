import { LOCALE_PATTERN, type LocalizedText } from '@qr/domain';
import { z } from 'zod';

/** Bounds of one localised text: STRUCTURE_LIMITS or MENU_LIMITS in @qr/domain. */
export interface LocalizedTextBounds {
  /** Longest value of one language after trimming, in UTF-16 code units. */
  readonly maxLength: number;
  /** Longest value as sent, before trimming. */
  readonly maxRawLength: number;
  /** Most languages. */
  readonly maxLocales: number;
}

/**
 * A localised text (locale -> non-blank string) mirroring SQL `is_localized_text_within`: at least
 * one and at most `maxLocales` languages, each value trimmed and at most `maxLength` long. The
 * database bound counts code points, never more than the code units counted here.
 */
export function localizedTextSchema(bounds: LocalizedTextBounds): z.ZodType<LocalizedText> {
  const { maxLength, maxRawLength, maxLocales } = bounds;
  return z
    .record(z.string(), z.unknown())
    .superRefine((obj, ctx) => {
      const push = (path: string[], message: string, input: unknown): void => {
        ctx.issues.push({ code: 'custom', path, message, input });
      };
      const entries = Object.entries(obj);
      if (entries.length === 0) {
        push([], 'must contain at least one locale', obj);
        return;
      }
      if (entries.length > maxLocales) push([], `must contain at most ${maxLocales} locales`, obj);
      for (const [key, value] of entries) {
        if (!LOCALE_PATTERN.test(key)) push([key], 'must be a valid locale tag', key);
        if (typeof value !== 'string') push([key], 'must be a string', value);
        else if (value.includes('\0')) push([key], 'must not contain NUL bytes', value);
        else if (value.length > maxRawLength || value.trim().length > maxLength)
          push([key], `must be at most ${maxLength} characters`, value);
        else if (value.trim().length === 0) push([key], 'must not be blank', value);
      }
    })
    .transform((obj): LocalizedText => {
      const clean: Record<string, string> = {};
      for (const [key, value] of Object.entries(obj)) {
        if (typeof value === 'string') clean[key] = value.trim();
      }
      return clean;
    });
}
