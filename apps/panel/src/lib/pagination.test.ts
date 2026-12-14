import { describe, expect, it } from 'vitest';
import { buildListUrl, mergePageItems } from './pagination';

describe('pagination helpers', () => {
  it('builds list URLs omitting undefined and empty parameters', () => {
    expect(buildListUrl('/products', { archived: 'exclude', q: '', limit: 50 })).toBe(
      '/products?archived=exclude&limit=50',
    );
    expect(buildListUrl('/audit', { entity: 'brands', cursor: 'abc', limit: 20 })).toBe(
      '/audit?entity=brands&cursor=abc&limit=20',
    );
    expect(buildListUrl('/brands', {})).toBe('/brands');
  });

  it('merges pages while deduplicating by key and preserving order', () => {
    const page1 = [
      { id: '1', name: 'A' },
      { id: '2', name: 'B' },
    ];
    const page2 = [
      { id: '2', name: 'B-dup' },
      { id: '3', name: 'C' },
    ];
    expect(mergePageItems(page1, page2, (x) => x.id)).toEqual([
      { id: '1', name: 'A' },
      { id: '2', name: 'B' },
      { id: '3', name: 'C' },
    ]);
  });
});
