import type { MenuData, Method, Product } from '../types';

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
    items: { id: string; name: string; priceMinor: number; available: boolean }[];
  }[];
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

/**
 * Builds the storefront's menu from the branch-default response and, when the branch offers
 * English, the English one. Prices, availability and settings always come from `primary`.
 */
export function toMenuData(primary: ApiMenu, english?: ApiMenu): MenuData {
  const englishNames = new Map<string, string>();
  if (english?.locale === 'en')
    for (const section of english.sections) {
      englishNames.set('section:' + section.id, section.name);
      for (const item of section.items) englishNames.set(item.id, item.name);
    }
  const items: Product[] = primary.sections.flatMap((section) =>
    section.items.map((item) => ({
      id: item.id,
      categoryId: section.id,
      name: item.name,
      nameEn: englishNames.get(item.id) ?? item.name,
      priceMinor: item.priceMinor,
      available: item.available,
    })),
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
