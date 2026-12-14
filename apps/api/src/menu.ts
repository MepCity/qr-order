import { isOrderable, localize, negotiateLocale } from '@qr/domain';
import type { PoolClient } from 'pg';
import { loadCatalog, type Catalog } from './menu.repository.js';
import type { Point } from './point.repository.js';
import { orderingStatus, pointSettings, publicSettings } from './settings.js';
import { usableVisitId } from './visits.repository.js';

export interface LocaleChoice {
  readonly requested?: string | undefined;
  readonly acceptLanguage?: string | undefined;
}

/**
 * The guest menu of one point: the bound menu localised to the negotiated locale, plus whether
 * ordering is open. A closed point still shows its menu and says why it is closed.
 */
export async function guestMenu(db: PoolClient, p: Point, choice: LocaleChoice) {
  const { locales, defaultLocale } = p.branch;
  const locale = negotiateLocale({ available: locales, fallback: defaultLocale, ...choice });
  const settings = pointSettings(p.settings, p.capabilities);
  const { menuId } = p;
  const status = orderingStatus({
    settings,
    timeZone: p.branch.timeZone,
    hasMenu: menuId !== null,
    // An AUTO point opens a visit with the first session, so it is never closed for lack of one.
    visitAvailable:
      settings.resolved.visit.mode === 'AUTO' || (await usableVisitId(db, p)) !== null,
    at: new Date(),
  });
  const menu: Catalog = menuId
    ? await loadCatalog(db, menuId, p.branchId, null)
    : { sections: [], items: [], options: new Map() };
  const text = (value: Readonly<Record<string, string>>) => localize(value, locale, defaultLocale);
  return {
    mode: 'DEMO',
    brand: p.brand,
    branch: { name: p.branch.name },
    point: { label: text(p.label), kind: p.kind },
    currency: p.branch.currency,
    timeZone: p.branch.timeZone,
    locale,
    locales,
    defaultLocale,
    ordering: status,
    settings: publicSettings(settings, status),
    sections: menu.sections.map((section) => ({
      id: section.id,
      name: text(section.name),
      items: menu.items
        .filter((item) => item.sectionId === section.id)
        .map((item) => {
          const groups = menu.options.get(item.productId) ?? [];
          return {
            id: item.productId,
            name: text(item.name),
            ...(item.description ? { description: text(item.description) } : {}),
            priceMinor: item.priceMinor,
            // Not orderable now when a required group has too few choices on sale.
            available: item.available && isOrderable(groups),
            optionGroups: groups.map((group) => ({
              id: group.id,
              name: text(group.name),
              min: group.min,
              max: group.max,
              choices: group.choices.map((choice) => ({
                id: choice.id,
                name: text(choice.name),
                priceDeltaMinor: choice.priceDeltaMinor,
                available: choice.available,
              })),
            })),
          };
        }),
    })),
  };
}
