import type { MenuData, Method, OptionGroup, Product } from '../types';
import { MAX_GROUPS_PER_LINE, OPTION_ID, orderable } from './options';

/** QR token as printed: 128 random bits, base64url, 22 characters. */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/** The guest menu as `GET /v1/q/{token}/menu?locale=…` returns it (docs/api.md). */
export interface ApiMenu {
  mode?: string;
  brand: { name: string; theme: string };
  branch: { name: string };
  point: { label: string; kind: string };
  currency: string;
  locale: string;
  locales: string[];
  defaultLocale: string;
  ordering: { open: boolean; reason?: string };
  settings: { version: string; payment: { methods: Method[] }; ordering: { notes: boolean } };
  sections: {
    id: string;
    name: string;
    items: {
      id: string;
      name: string;
      priceMinor: number;
      available: boolean;
      optionGroups?: unknown;
    }[];
  }[];
}

/** One option group as the menu sends it (docs/api.md). */
interface ApiOptionGroup {
  id: string;
  name: string;
  min: number;
  max: number;
  choices: { id: string; name: string; priceDeltaMinor: number; available: boolean }[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Rejects a body that does not look like a menu; `mode` never decides whether it opens. */
export function isApiMenu(value: unknown): value is ApiMenu {
  if (!isObject(value)) return false;
  const { brand, branch, point, settings, sections, ordering } = value;
  return (
    isObject(brand) &&
    typeof brand.name === 'string' &&
    typeof brand.theme === 'string' &&
    isObject(branch) &&
    typeof branch.name === 'string' &&
    isObject(point) &&
    typeof point.label === 'string' &&
    typeof value.currency === 'string' &&
    typeof value.locale === 'string' &&
    isObject(ordering) &&
    typeof ordering.open === 'boolean' &&
    isObject(settings) &&
    typeof settings.version === 'string' &&
    /^[a-f0-9]{32}$/.test(settings.version) &&
    isObject(settings.payment) &&
    Array.isArray(settings.payment.methods) &&
    isObject(settings.ordering) &&
    typeof settings.ordering.notes === 'boolean' &&
    Array.isArray(sections) &&
    sections.every(
      (section) =>
        isObject(section) &&
        typeof section.id === 'string' &&
        typeof section.name === 'string' &&
        Array.isArray(section.items),
    )
  );
}

const count = (value: unknown, least: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= least;

function isOptionGroup(value: unknown): value is ApiOptionGroup {
  if (!isObject(value)) return false;
  const { id, name, min, max, choices } = value;
  return (
    typeof id === 'string' &&
    OPTION_ID.test(id) &&
    typeof name === 'string' &&
    count(min, 0) &&
    count(max, Math.max(min, 1)) &&
    Array.isArray(choices) &&
    choices.every(
      (choice) =>
        isObject(choice) &&
        typeof choice.id === 'string' &&
        OPTION_ID.test(choice.id) &&
        typeof choice.name === 'string' &&
        count(choice.priceDeltaMinor, 0) &&
        typeof choice.available === 'boolean',
    )
  );
}

/**
 * The option groups of one item. Missing means none (an older API); a malformed list returns
 * undefined, and the item is then shown as not orderable rather than sold without its options.
 */
function optionGroups(value: unknown): ApiOptionGroup[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_GROUPS_PER_LINE) return undefined;
  return value.every(isOptionGroup) ? value : undefined;
}

/**
 * Builds the storefront's menu from the branch-default response and, when the branch offers
 * English, the English one. Prices, availability and settings always come from `primary`.
 */
export function toMenuData(primary: ApiMenu, english?: ApiMenu): MenuData {
  const englishNames = new Map<string, string>();
  if (english?.locale === 'en')
    for (const section of english.sections) {
      englishNames.set('section:' + section.id, section.name);
      for (const item of section.items) {
        englishNames.set(item.id, item.name);
        // Groups and choices are tenant-wide, so their ids name them across products.
        for (const group of optionGroups(item.optionGroups) ?? []) {
          englishNames.set('group:' + group.id, group.name);
          for (const choice of group.choices)
            englishNames.set('choice:' + group.id + ':' + choice.id, choice.name);
        }
      }
    }
  const items: Product[] = primary.sections.flatMap((section) =>
    section.items.map((item) => {
      const groups = optionGroups(item.optionGroups);
      const offered: OptionGroup[] = (groups ?? []).map((group) => ({
        id: group.id,
        name: group.name,
        nameEn: englishNames.get('group:' + group.id) ?? group.name,
        min: group.min,
        max: group.max,
        choices: group.choices.map((choice) => ({
          id: choice.id,
          name: choice.name,
          nameEn: englishNames.get('choice:' + group.id + ':' + choice.id) ?? choice.name,
          priceDeltaMinor: choice.priceDeltaMinor,
          available: choice.available,
        })),
      }));
      return {
        id: item.id,
        categoryId: section.id,
        name: item.name,
        nameEn: englishNames.get(item.id) ?? item.name,
        priceMinor: item.priceMinor,
        // The API already does this; checked again so a required group can never be skipped.
        available: item.available && groups !== undefined && orderable(offered),
        optionGroups: offered,
      };
    }),
  );
  return {
    ...(primary.mode === undefined ? {} : { mode: primary.mode }),
    venue: primary.brand.name + ' · ' + primary.branch.name,
    brand: primary.brand.theme,
    point: primary.point.label,
    currency: primary.currency,
    policy: {
      methods: primary.ordering.open ? primary.settings.payment.methods : [],
      version: primary.settings.version,
    },
    notes: primary.settings.ordering.notes,
    categories: primary.sections.map((section) => ({
      id: section.id,
      name: section.name,
      nameEn: englishNames.get('section:' + section.id) ?? section.name,
    })),
    items,
  };
}
