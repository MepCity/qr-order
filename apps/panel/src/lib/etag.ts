const ETAG_PATTERN = /^"(0|[1-9][0-9]*)"$/;

/** Formats an integer version as a strong If-Match ETag header value. */
export function formatIfMatch(version: number): string {
  if (!Number.isSafeInteger(version) || version < 0) {
    throw new RangeError('Version must be a nonnegative safe integer');
  }
  return `"${version}"`;
}

/** Parses a strong integer ETag header returned by the admin API. */
export function parseEtag(header: string | null | undefined): number | null {
  if (!header) return null;
  const match = ETAG_PATTERN.exec(header.trim());
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export interface FieldDiff {
  readonly field: string;
  readonly local: string;
  readonly remote: string;
}

function stableText(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/** Compares draft values against freshly reloaded server values for 412 conflict banners. */
export function diffFields<T extends object>(
  local: T,
  remote: T,
  keys: readonly (keyof T)[],
): FieldDiff[] {
  const diffs: FieldDiff[] = [];
  for (const key of keys) {
    const localText = stableText(local[key]);
    const remoteText = stableText(remote[key]);
    if (localText !== remoteText) {
      diffs.push({ field: String(key), local: localText, remote: remoteText });
    }
  }
  return diffs;
}
