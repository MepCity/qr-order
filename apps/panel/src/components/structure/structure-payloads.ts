import type { Currency, LocalizedText, ServicePointKind } from '@qr/domain';
import { diffFields, type FieldDiff } from '../../lib/etag';
import type { AreaDto, BranchDto, BrandDto, PointDto } from '../../lib/types';

export function parseLocalesCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface BranchPayload {
  readonly name: string;
  readonly currency: Currency;
  readonly timeZone: string;
  readonly locales: readonly string[];
  readonly defaultLocale: string;
}

export function buildBranchPayload(input: {
  name: string;
  currency: Currency;
  timeZone: string;
  localesText: string;
  defaultLocale: string;
}): BranchPayload {
  return {
    name: input.name,
    currency: input.currency,
    timeZone: input.timeZone,
    locales: parseLocalesCsv(input.localesText),
    defaultLocale: input.defaultLocale.trim(),
  };
}

export function diffBrand(local: { name: string; theme: string }, remote: BrandDto): FieldDiff[] {
  return diffFields(local, { name: remote.name, theme: remote.theme }, ['name', 'theme']);
}

export function diffBranch(local: BranchPayload, remote: BranchDto): FieldDiff[] {
  return diffFields(
    local,
    {
      name: remote.name,
      currency: remote.currency,
      timeZone: remote.timeZone,
      locales: remote.locales,
      defaultLocale: remote.defaultLocale,
    },
    ['name', 'currency', 'timeZone', 'locales', 'defaultLocale'],
  );
}

export function diffArea(local: { name: string }, remote: AreaDto): FieldDiff[] {
  return diffFields(local, { name: remote.name }, ['name']);
}

export function diffPoint(
  local: { areaId: string | null; kind: ServicePointKind; label: LocalizedText },
  remote: PointDto,
): FieldDiff[] {
  return diffFields(local, { areaId: remote.areaId, kind: remote.kind, label: remote.label }, [
    'areaId',
    'kind',
    'label',
  ]);
}
