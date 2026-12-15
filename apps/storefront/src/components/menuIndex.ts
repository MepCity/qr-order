import { guestTheme } from '@qr/guest-theme';
import type { MenuData, Product } from '../types';

export function normalize(value: string) {
  return value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ı', 'i').trim();
}
/** Search runs over the names in the menu's language; switching language searches the new names. */
const terms = (value: { name: string }) => normalize(value.name);

// The index lives for the lifetime of one menu response. Never cache by product
// ID globally since the same ID can carry different prices across tenants.
export function indexMenu(data: MenuData) {
  const theme = guestTheme(data.brand);
  // Section order comes from the menu itself (menu_sections.position).
  const categories = data.categories;
  const groups = categories.map((category) => ({
    category,
    terms: terms(category),
    products: [] as Product[],
  }));
  const byCategory = new Map(groups.map((group) => [group.category.id, group]));
  const byId = new Map<string, Product>();
  const search = new Map<Product, string>();
  for (const item of data.items) {
    byCategory.get(item.categoryId)?.products.push(item);
    byId.set(item.id, item);
    search.set(item, terms(item));
  }
  const picks = theme.featured
    .map((id) => byId.get(id))
    .filter((p): p is Product => !!p?.available && !!theme.photoFor(p.id));
  const showcaseFeatured = picks.length > 0;
  const showcase =
    picks[0] ??
    data.items.find((p) => p.available && !!theme.photoFor(p.id)) ??
    data.items.find((p) => p.available);
  function select(categoryId: string, term: string) {
    const sections = [];
    for (const group of groups) {
      if (categoryId && group.category.id !== categoryId) continue;
      const all = group.terms.includes(term);
      const items = group.products.filter((item) => all || search.get(item)?.includes(term));
      if (items.length) sections.push({ category: group.category, items });
    }
    return { sections };
  }
  return { theme, categories, showcase, showcaseFeatured, select };
}
