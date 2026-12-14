import type { Currency, LocalizedText } from '@qr/domain';
import { diffFields, type FieldDiff } from '../../lib/etag';
import { majorToMinor, type MoneyParseError } from '../../lib/money';
import type {
  MenuItemDto,
  MenuSectionDto,
  OptionChoiceDto,
  OptionGroupDto,
  ProductDto,
} from '../../lib/types';

export function trimLocalized(input: Readonly<Record<string, string>>): LocalizedText {
  const out: Record<string, string> = {};
  for (const [locale, value] of Object.entries(input)) {
    const trimmed = value.trim();
    if (trimmed) out[locale] = trimmed;
  }
  return out;
}

export interface ProductPayload {
  readonly name: LocalizedText;
  readonly description: LocalizedText | null;
  readonly taxRateBp: number;
  readonly station: string;
}

export function buildProductPayload(input: {
  name: Readonly<Record<string, string>>;
  description: Readonly<Record<string, string>>;
  taxRateBp: string;
  station: string;
}): ProductPayload {
  const cleanedDesc = trimLocalized(input.description);
  const parsedTax = Number.parseInt(input.taxRateBp.trim(), 10);
  return {
    name: trimLocalized(input.name),
    description: Object.keys(cleanedDesc).length > 0 ? cleanedDesc : null,
    taxRateBp: Number.isNaN(parsedTax) ? -1 : parsedTax,
    station: input.station.trim(),
  };
}

export function diffProduct(local: ProductPayload, remote: ProductDto): FieldDiff[] {
  return diffFields(
    local,
    {
      name: remote.name,
      description: remote.description,
      taxRateBp: remote.taxRateBp,
      station: remote.station,
    },
    ['name', 'description', 'taxRateBp', 'station'],
  );
}

export function buildOptionGroupPayload(input: {
  name: Readonly<Record<string, string>>;
  min: string;
  max: string;
}) {
  return {
    name: trimLocalized(input.name),
    min: Number.parseInt(input.min, 10),
    max: Number.parseInt(input.max, 10),
  };
}

export function diffOptionGroup(
  local: { name: LocalizedText; min: number; max: number },
  remote: OptionGroupDto,
): FieldDiff[] {
  return diffFields(local, { name: remote.name, min: remote.min, max: remote.max }, [
    'name',
    'min',
    'max',
  ]);
}

export type ChoicePayloadResult =
  | {
      readonly ok: true;
      readonly payload: {
        readonly name: LocalizedText;
        readonly priceDeltaMinor: number;
        readonly productId: string | null;
        readonly available: boolean;
      };
    }
  | { readonly ok: false; readonly reason: MoneyParseError };

export function buildOptionChoicePayload(
  input: {
    name: Readonly<Record<string, string>>;
    deltaMajor: string;
    productId: string;
    available: boolean;
  },
  currency: Currency,
): ChoicePayloadResult {
  const parsed = majorToMinor(input.deltaMajor, currency, { allowZero: true });
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  return {
    ok: true,
    payload: {
      name: trimLocalized(input.name),
      priceDeltaMinor: parsed.minor,
      productId: input.productId || null,
      available: input.available,
    },
  };
}

export function diffOptionChoice(
  local: {
    name: LocalizedText;
    priceDeltaMinor: number;
    productId: string | null;
    available: boolean;
  },
  remote: OptionChoiceDto,
): FieldDiff[] {
  return diffFields(
    local,
    {
      name: remote.name,
      priceDeltaMinor: remote.priceDeltaMinor,
      productId: remote.productId,
      available: remote.available,
    },
    ['name', 'priceDeltaMinor', 'productId', 'available'],
  );
}

export function diffMenuSection(localName: LocalizedText, remote: MenuSectionDto): FieldDiff[] {
  return diffFields({ name: localName }, { name: remote.name }, ['name']);
}

export function diffMenuItem(
  local: { priceMinor: number; available: boolean; sectionId: string },
  remote: MenuItemDto,
): FieldDiff[] {
  return diffFields(
    local,
    {
      priceMinor: remote.priceMinor,
      available: remote.available,
      sectionId: remote.sectionId,
    },
    ['priceMinor', 'available', 'sectionId'],
  );
}

export type OverridePayloadResult =
  | {
      readonly ok: true;
      readonly payload: { priceDeltaMinor: number | null; available: boolean | null };
    }
  | { readonly ok: false; readonly reason: MoneyParseError };

export function buildOverridePayload(
  priceMajor: string,
  availState: 'default' | 'true' | 'false',
  currency: Currency,
): OverridePayloadResult {
  let priceDeltaMinor: number | null = null;
  if (priceMajor.trim() !== '') {
    const parsed = majorToMinor(priceMajor, currency, { allowZero: true });
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    priceDeltaMinor = parsed.minor;
  }
  const available = availState === 'default' ? null : availState === 'true';
  return { ok: true, payload: { priceDeltaMinor, available } };
}
