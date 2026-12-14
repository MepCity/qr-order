/**
 * Limits of the structure a business manages: brands, branches, areas and service points. The
 * admin API validates against these values; the CHECK constraints in
 * packages/database/migrations/0001_foundation.sql and 0002_hierarchy.sql mirror them as the last
 * line of defence (a schema test compares the two).
 *
 * Lengths are counted the way the API reads them: UTF-16 code units of the trimmed value. The
 * database counts code points (char_length), never more than code units, so every value the API
 * accepts fits there too.
 */
export const STRUCTURE_LIMITS = Object.freeze({
  /** A brand, branch or area name, and each language of a point label, after trimming. */
  maxNameLength: 200,
  /** The same values as sent, before trimming: bounds the work spent on surrounding whitespace. */
  maxNameRawLength: 250,
  /** An IANA time zone name. */
  maxTimeZoneLength: 64,
  /** Languages of a branch, and of a point label. */
  maxLocales: 20,
} as const);

/** Key of a guest theme (@qr/guest-theme). Unknown keys fall back to the neutral theme. */
export const THEME_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * Shape of an IANA time zone name. Whether the zone exists is checked separately (isTimeZone): the
 * database knows only the shape.
 */
export const TIME_ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;
