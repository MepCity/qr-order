import { guestTheme } from '@qr/guest-theme';
import type { MenuData, Product } from '../types';

export function normalize(value: string) {
  return value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ı', 'i').trim();
}
const terms = (value: { name: string; nameEn: string }) =>
  normalize(value.name + ' ' + value.nameEn);

// The index lives for the lifetime of one menu response. Never cache by product
// ID globally since the same ID can carry different prices across tenants.
export function indexMenu(data: MenuData) {
  const theme = guestTheme(data.brand);
  const ranks = new Map(theme.categoryOrder.map((id, i) => [id, i]));
  const rank = (id: string) => ranks.get(id) ?? ranks.size;
  const categories = [...data.categories].sort((a, b) => rank(a.id) - rank(b.id));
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
  const promoted = new Set(picks);
  function select(categoryId: string, term: string) {
    const home = !term && !categoryId;
    const sections = [];
    for (const group of groups) {
      if (categoryId && group.category.id !== categoryId) continue;
      const all = group.terms.includes(term);
      const items = group.products.filter(
        (item) => !(home && promoted.has(item)) && (all || search.get(item)?.includes(term)),
      );
      if (items.length) sections.push({ category: group.category, items });
    }
    return { featured: home ? picks : [], sections };
  }
  return { theme, categories, select };
}
