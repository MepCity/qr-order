import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildListUrl, fetchAllPages, mergePageItems } from './pagination';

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

describe('fetchAllPages', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Serves `pages` pages of one item each; the last page has no next cursor. */
  function stubPages(pages: number): string[] {
    const urls: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      urls.push(url);
      const cursor = new URL(url, 'http://panel.test').searchParams.get('cursor');
      const index = cursor ? Number.parseInt(cursor, 10) : 0;
      const nextCursor = index + 1 < pages ? String(index + 1) : null;
      const body = JSON.stringify({ items: [{ id: `item-${index}` }], nextCursor });
      return Promise.resolve(
        new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
      );
    });
    return urls;
  }

  it('collects every page and reports no truncation when the list ends', async () => {
    const urls = stubPages(3);
    const result = await fetchAllPages<{ id: string }>('/branches', { archived: 'include' });
    expect(result).toEqual({
      items: [{ id: 'item-0' }, { id: 'item-1' }, { id: 'item-2' }],
      truncated: false,
    });
    expect(urls).toEqual([
      '/api/admin/branches?archived=include&limit=100',
      '/api/admin/branches?archived=include&limit=100&cursor=1',
      '/api/admin/branches?archived=include&limit=100&cursor=2',
    ]);
  });

  it('reports truncation when the page cap is reached with more pages left', async () => {
    const urls = stubPages(5);
    const result = await fetchAllPages<{ id: string }>('/points', {}, undefined, 3);
    expect(result.items).toHaveLength(3);
    expect(result.truncated).toBe(true);
    expect(urls).toHaveLength(3);
  });

  it('does not report truncation when the last page coincides with the cap', async () => {
    stubPages(3);
    const result = await fetchAllPages<{ id: string }>('/points', {}, undefined, 3);
    expect(result).toMatchObject({ truncated: false });
    expect(result.items).toHaveLength(3);
  });
});
